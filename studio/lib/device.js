// Device and hardware detection, and the rule that decides where a render runs.
// Shared by the studio (browser) and the PC agent / MCP server (Node), like shots.js, so both sides decide the same way.
//
//   detectDevice()        browser only: what this phone, tablet or computer is and what its GPU can do
//   classifyDevice(s)     phone | tablet | desktop, from user-agent hints, screen and touch
//   gpuTier(renderer)     low | mid | high, from the WebGL/WebGPU renderer name
//   jobWork(job)          frames, megapixels and CPU minutes for a job (same formula as src/job.js estimate)
//   chooseRenderTarget()  browser | local | cloud, with the rule that picked it and why
//
// Nothing here is sent anywhere: the profile stays in the page and is shown to the user in Engines.

// ------------------------------------------------------------------ settings you can change
// Every number the routing rule uses. Change these, not the rule.
export const ROUTING = {
  localMaxMinutes: 30,      // a Blender render on this PC longer than this goes to the cloud, so the PC stays free
  mobileMaxMegapixels: 9,   // phones and tablets render in the browser up to this many megapixel-frames (one 4K still is ~8.3)
  weakMaxMegapixels: 25,    // computers with a low-end GPU and no Blender render in the browser up to this much
  lowBatteryLevel: 0.2,     // below 20 % and not charging counts as low power
  referenceCores: 2,        // the CPU estimate in src/job.js is for a 2-core machine
};

// ------------------------------------------------------------------ classification (pure, testable)
const MOBILE_UA = /iPhone|iPod|Android.+Mobile|Windows Phone|Mobile Safari|Opera Mini|IEMobile/i;
const TABLET_UA = /iPad|Tablet|Android(?!.*Mobile)|Silk|Kindle|PlayBook/i;

/** phone | tablet | desktop. Signals: userAgentData.mobile, user agent, iPadOS (reports as a Mac with touch), screen and pointer. */
export function classifyDevice(s = {}) {
  const ua = s.userAgent || ""; const touch = (s.maxTouchPoints || 0) > 0; const shortSide = Math.min(s.screenWidth || 0, s.screenHeight || 0);
  if (s.uaMobile === true || MOBILE_UA.test(ua)) return "phone";
  if (TABLET_UA.test(ua)) return "tablet";
  if (/Macintosh/.test(ua) && (s.maxTouchPoints || 0) > 1) return "tablet"; // iPadOS 13+ asks for the desktop site
  if (touch && s.coarsePointer && !s.finePointer) return shortSide && shortSide < 600 ? "phone" : "tablet"; // touch-only, e.g. Android with a desktop UA
  return "desktop";
}

/** low | mid | high from a GPU name (WebGL unmasked renderer or WebGPU adapter info). Unknown names are "mid". */
export function gpuTier(name = "") {
  const n = String(name).toLowerCase();
  if (!n) return "unknown";
  if (/swiftshader|llvmpipe|software|basic render|microsoft basic/.test(n)) return "low"; // no hardware GPU
  if (/rtx|quadro|radeon (rx|pro)|rx \d{3,4}|apple m\d (pro|max|ultra)|geforce gtx (10[6-8]0|16)|arc a[57]/.test(n)) return "high";
  if (/apple m\d|apple gpu|geforce|radeon|arc|iris xe|adreno.*(7[3-9]\d|8\d\d)|mali-g(7[1-9]|[89]\d|7\d\d)|immortalis/.test(n)) return "mid";
  if (/intel.*(uhd|hd graphics)|mali|adreno|powervr|videocore|tegra/.test(n)) return "low";
  return "mid";
}

// ------------------------------------------------------------------ browser detection
/** Collect what the browser tells us about this device. Async because WebGPU and battery answer with promises. */
export async function detectDevice(nav = globalThis.navigator, win = globalThis) {
  const uad = nav?.userAgentData; const mq = (q) => !!win?.matchMedia?.(q).matches;
  const s = {
    userAgent: nav?.userAgent || "", uaMobile: uad ? !!uad.mobile : null, platform: uad?.platform || nav?.platform || "",
    screenWidth: win?.screen?.width || 0, screenHeight: win?.screen?.height || 0, pixelRatio: win?.devicePixelRatio || 1,
    maxTouchPoints: nav?.maxTouchPoints || 0, coarsePointer: mq("(pointer: coarse)"), finePointer: mq("(any-pointer: fine)"),
    memoryGB: nav?.deviceMemory ?? null, cores: nav?.hardwareConcurrency ?? null, // Chrome caps deviceMemory at 8; Safari reports neither
    saveData: !!nav?.connection?.saveData, network: nav?.connection?.effectiveType || null,
  };
  try { if (uad?.getHighEntropyValues) { const h = await uad.getHighEntropyValues(["model", "platformVersion", "architecture"]); s.model = h.model || null; s.architecture = h.architecture || null; } } catch {}
  s.webgl = probeWebGL(win); s.webgpu = await probeWebGPU(nav);
  try { if (nav?.getBattery) { const b = await nav.getBattery(); s.battery = { level: b.level, charging: b.charging }; } } catch {}
  s.class = classifyDevice(s);
  s.gpu = s.webgpu?.description || s.webgpu?.device || s.webgpu?.vendor || s.webgl?.renderer || "";
  s.gpuTier = gpuTier(s.webgl?.renderer || s.gpu);
  s.lowPower = s.saveData || (s.battery ? !s.battery.charging && s.battery.level < ROUTING.lowBatteryLevel : false);
  return s;
}

function probeWebGL(win) {
  try {
    const c = win.document.createElement("canvas"); const gl = c.getContext("webgl2") || c.getContext("webgl"); if (!gl) return null;
    const dbg = gl.getExtension("WEBGL_debug_renderer_info"); // Firefox and Safari may mask the name
    const out = { version: typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext ? 2 : 1,
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) };
    gl.getExtension("WEBGL_lose_context")?.loseContext(); return out;
  } catch { return null; }
}

async function probeWebGPU(nav) {
  try {
    if (!nav?.gpu) return null; const a = await nav.gpu.requestAdapter(); if (!a) return null;
    const info = a.info || (a.requestAdapterInfo ? await a.requestAdapterInfo() : {}) || {};
    return { vendor: info.vendor || "", architecture: info.architecture || "", device: info.device || "", description: info.description || "",
      maxTextureDimension2D: a.limits?.maxTextureDimension2D ?? null, maxBufferSize: a.limits?.maxBufferSize ?? null };
  } catch { return null; }
}

/** Largest still the browser can render on this device (texture limit, halved on phones to spare memory). */
export function browserMaxSize(device = {}) {
  const tex = device.webgl?.maxRenderbufferSize || device.webgl?.maxTextureSize || 4096;
  return device.class === "phone" ? Math.min(tex, 4096) : tex;
}

// ------------------------------------------------------------------ work estimate
/** Seconds per frame for Blender Cycles on the reference 2-core CPU (also used by src/job.js estimate). */
export const secondsPerFrameCpu = (megapixels, samples) => 4 + megapixels * samples * 1.4;

/** job = {kind, width, height, frames, samples}. Returns megapixel-frames and CPU minutes on the reference machine. */
export function jobWork({ kind = "stills", width = 1920, height = 1080, frames = 1, samples = 16 } = {}) {
  const mp = (width * height) / 1e6; const n = kind === "interactive" ? 0 : Math.max(1, frames);
  return { frames: n, megapixels: mp, megapixelFrames: mp * n, cpuMinutes: (n * secondsPerFrameCpu(mp, samples)) / 60 };
}

/** Minutes this job would take with Blender on the PC the agent runs on. The worker renders on the CPU (cycles device CPU). */
export function localMinutes(work, hw = {}) {
  const cores = Math.max(1, hw.cores || ROUTING.referenceCores);
  return work.cpuMinutes * (ROUTING.referenceCores / cores);
}

// ------------------------------------------------------------------ the routing rule
// Rules are checked from top to bottom; the first one that matches decides.
// Each rule says where the render goes and why, in words shown to the user.
//   ctx.device  from detectDevice() (class, gpuTier, lowPower)
//   ctx.agent   null, or {blender: bool, busy: number of running jobs, hardware: {cores, ...}} from the PC agent
//   ctx.job     {kind, width, height, frames, samples}
//   ctx.bimjaScene  true when a BIMja render scene is loaded (Blender cannot render glTF here)
export const RULES = [
  { id: "interactive", target: "browser", why: "Interactive viewers are built in the browser.",
    when: (c) => c.job.kind === "interactive" },
  { id: "not-bimja-scene", target: "browser", why: "Blender needs a BIMja render scene, so this glTF renders in the browser.",
    when: (c) => !c.bimjaScene },
  { id: "mobile-heavy", target: "cloud", why: "Too heavy for this phone or tablet, so Blender renders it in the cloud.",
    when: (c) => isMobile(c) && !hasBlender(c) && (c.job.kind === "video" || c.work.megapixelFrames > ROUTING.mobileMaxMegapixels) },
  { id: "mobile-light", target: "browser", why: "Small enough to render on this phone or tablet.",
    when: (c) => isMobile(c) && !hasBlender(c) },
  { id: "pc-busy", target: "cloud", why: "Blender on your PC is already rendering, so this goes to the cloud.",
    when: (c) => hasBlender(c) && (c.agent.busy || 0) > 0 },
  { id: "pc-long", target: "cloud", why: `Longer than ${ROUTING.localMaxMinutes} min on your PC, so it goes to the cloud and the PC stays free.`,
    when: (c) => hasBlender(c) && c.localMinutes > ROUTING.localMaxMinutes },
  { id: "pc", target: "local", why: "Path-traced with Blender on your PC.",
    when: (c) => hasBlender(c) },
  { id: "low-power-heavy", target: "cloud", why: "This device is saving power and the render is heavy, so it goes to the cloud.",
    when: (c) => c.device.lowPower && (c.job.kind === "video" || c.work.megapixelFrames > ROUTING.mobileMaxMegapixels) },
  { id: "weak-gpu-heavy", target: "cloud", why: "This computer's graphics are too weak for a render this size, so it goes to the cloud.",
    when: (c) => c.device.gpuTier === "low" && c.work.megapixelFrames > ROUTING.weakMaxMegapixels },
  { id: "default", target: "browser", why: "Renders instantly in the browser.",
    when: () => true },
];
const isMobile = (c) => c.device.class === "phone" || c.device.class === "tablet";
const hasBlender = (c) => !!c.agent?.blender;

/**
 * Where to render: {target: "browser"|"local"|"cloud", rule, why, auto}.
 * preference "auto" applies RULES; "browser", "local" or "cloud" is the user's manual override and always wins.
 */
export function chooseRenderTarget({ device = {}, agent = null, job = {}, bimjaScene = true, preference = "auto" } = {}) {
  const work = jobWork(job); const ctx = { device, agent, job, bimjaScene, work, localMinutes: localMinutes(work, agent?.hardware) };
  if (preference && preference !== "auto") return { target: preference, rule: "manual", why: "You picked this engine.", auto: false, work, localMinutes: ctx.localMinutes };
  const r = RULES.find((x) => x.when(ctx));
  return { target: r.target, rule: r.id, why: r.why, auto: true, work, localMinutes: ctx.localMinutes };
}

/** phone | tablet | desktop layout: the user's choice ("auto" follows the device). */
export const layoutFor = (device = {}, choice = "auto") => (choice && choice !== "auto" ? choice : device.class === "tablet" ? "tablet" : device.class === "phone" ? "phone" : "desktop");

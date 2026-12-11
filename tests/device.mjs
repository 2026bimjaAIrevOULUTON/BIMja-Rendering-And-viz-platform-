// Device detection and the local-or-cloud routing rule (studio/lib/device.js), without a browser.
import assert from "node:assert/strict";
import { classifyDevice, gpuTier, chooseRenderTarget, jobWork, layoutFor, detectDevice, RULES, ROUTING, browserMaxSize } from "../studio/lib/device.js";
import { estimate } from "../src/job.js";

// --- which kind of device
const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", // iPadOS asks for the desktop site
  pixel: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  tab: "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
};
assert.equal(classifyDevice({ userAgent: UA.iphone, maxTouchPoints: 5 }), "phone");
assert.equal(classifyDevice({ userAgent: UA.pixel }), "phone");
assert.equal(classifyDevice({ userAgent: UA.win, uaMobile: true }), "phone", "userAgentData.mobile wins");
assert.equal(classifyDevice({ userAgent: UA.ipad, maxTouchPoints: 5 }), "tablet", "iPad with a desktop user agent");
assert.equal(classifyDevice({ userAgent: UA.ipad, maxTouchPoints: 0 }), "desktop", "a real Mac");
assert.equal(classifyDevice({ userAgent: UA.tab, maxTouchPoints: 10 }), "tablet");
assert.equal(classifyDevice({ userAgent: UA.win, maxTouchPoints: 10, coarsePointer: true, finePointer: true }), "desktop", "touch laptop with a mouse");
assert.equal(classifyDevice({ userAgent: UA.win, maxTouchPoints: 5, coarsePointer: true, finePointer: false, screenWidth: 412, screenHeight: 915 }), "phone", "touch-only, small screen");

// --- GPU tiers from renderer names
assert.equal(gpuTier("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)"), "high");
assert.equal(gpuTier("Apple M3 Max"), "high"); assert.equal(gpuTier("Apple M2"), "mid"); assert.equal(gpuTier("Apple GPU"), "mid");
assert.equal(gpuTier("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)"), "low"); assert.equal(gpuTier("Mali-G57 MC2"), "low"); assert.equal(gpuTier("Adreno (TM) 740"), "mid");
assert.equal(gpuTier("Google SwiftShader"), "low"); assert.equal(gpuTier(""), "unknown"); assert.equal(gpuTier("Something New 9000"), "mid");

// --- detection runs with what a browser offers (fake navigator) and fills the profile
const fakeNav = { userAgent: UA.iphone, maxTouchPoints: 5, hardwareConcurrency: 6, getBattery: async () => ({ level: 0.1, charging: false }) };
const fakeWin = { screen: { width: 393, height: 852 }, devicePixelRatio: 3, matchMedia: (q) => ({ matches: q.includes("coarse") }), document: { createElement: () => ({ getContext: () => null }) } };
const d = await detectDevice(fakeNav, fakeWin);
assert.equal(d.class, "phone"); assert.equal(d.cores, 6); assert.equal(d.webgl, null); assert.equal(d.lowPower, true, "10 % battery, not charging"); assert.equal(browserMaxSize(d), 4096);

// --- work estimate matches the Blender estimate in src/job.js
const job = { scene: "examples/pavilion.scene.json", output: { kind: "video", fps: 24, width: 1920, height: 1080, quality: "draft" }, shots: [{ kind: "orbit", name: "o", duration: 10, center: [0, 0, 0], radius: 10, height: 2, from_deg: 0, to_deg: 90 }] };
const e = estimate(job), w = jobWork({ kind: "video", width: 1920, height: 1080, frames: e.frames, samples: 16 });
assert.equal(Math.round(w.cpuMinutes), e.cpu_minutes); assert.equal(w.frames, 240);

// --- the routing rule
const still = { kind: "stills", width: 1920, height: 1080, frames: 1, samples: 16 };
const video = { kind: "video", width: 1920, height: 1080, frames: 240, samples: 16 };
const finalVideo = { ...video, samples: 128 };
const phone = { class: "phone", gpuTier: "mid" }, desk = { class: "desktop", gpuTier: "high" }, weak = { class: "desktop", gpuTier: "low" };
const pc = (cores = 8, busy = 0) => ({ blender: true, busy, hardware: { cores } });
const pick = (o) => { const r = chooseRenderTarget(o); return `${r.target}:${r.rule}`; };
assert.equal(pick({ device: phone, job: still }), "browser:mobile-light");
assert.equal(pick({ device: phone, job: video }), "cloud:mobile-heavy");
assert.equal(pick({ device: phone, job: { kind: "panorama", width: 8192, height: 4096, frames: 1 } }), "cloud:mobile-heavy");
assert.equal(pick({ device: phone, job: { kind: "interactive" } }), "browser:interactive");
assert.equal(pick({ device: phone, job: video, bimjaScene: false }), "browser:not-bimja-scene");
assert.equal(pick({ device: desk, job: still }), "browser:default", "no PC agent: instant browser render");
assert.equal(pick({ device: desk, agent: pc(), job: still }), "local:pc");
assert.equal(pick({ device: desk, agent: pc(), job: { ...video, width: 1280, height: 720 } }), "local:pc", "240 draft 720p frames on 8 cores: about 25 min");
assert.equal(pick({ device: desk, agent: pc(), job: video }), "cloud:pc-long", "240 draft 1080p frames on 8 cores: about 50 min");
assert.equal(pick({ device: desk, agent: pc(2), job: finalVideo }), "cloud:pc-long");
assert.equal(pick({ device: desk, agent: pc(8, 1), job: still }), "cloud:pc-busy");
assert.equal(pick({ device: weak, job: video }), "cloud:weak-gpu-heavy");
assert.equal(pick({ device: weak, job: still }), "browser:default");
assert.equal(pick({ device: { ...desk, lowPower: true }, job: video }), "cloud:low-power-heavy");
assert.equal(pick({ device: phone, agent: pc(), job: { ...video, width: 1280, height: 720 } }), "local:pc", "a phone connected to the PC agent (SSH tunnel) uses it");
// the manual override always wins
assert.equal(pick({ device: phone, job: video, preference: "browser" }), "browser:manual");
assert.equal(pick({ device: desk, agent: pc(), job: still, preference: "cloud" }), "cloud:manual");
// every rule has words for the user, and the last one catches everything
for (const r of RULES) assert.ok(r.id && r.why && ["browser", "local", "cloud"].includes(r.target), r.id);
assert.equal(RULES.at(-1).id, "default"); assert.ok(ROUTING.localMaxMinutes > 0);

// --- layout follows the device unless the user picks one
assert.equal(layoutFor({ class: "phone" }), "phone"); assert.equal(layoutFor({ class: "tablet" }), "tablet"); assert.equal(layoutFor({ class: "desktop" }), "desktop");
assert.equal(layoutFor({ class: "phone" }, "desktop"), "desktop");

console.log(`device OK: phone/tablet/desktop detection, GPU tiers, work estimate, ${RULES.length} routing rules, manual override, layout`);

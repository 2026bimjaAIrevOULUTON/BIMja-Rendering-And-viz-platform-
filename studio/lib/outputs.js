// Browser (realtime) outputs: stills, MP4/WebM video, 360 panoramas and a standalone interactive viewer.
// These render with the studio's realtime engine. For path-traced output send the same shots to Blender.
import * as THREE from "three";
import { cameraAt, frameCount } from "./shots.js";
import { aim } from "./scene3d.js";

const canvasBlob = (canvas, type = "image/png", q) => new Promise((ok) => canvas.toBlob(ok, type, q));

/** Render one camera at width x height into a PNG blob (offscreen size, the viewport is restored). */
export async function renderStill(renderer, scene, camera, cam, width, height) {
  const keep = { size: renderer.getSize(new THREE.Vector2()), pr: renderer.getPixelRatio(), aspect: camera.aspect, pos: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov };
  renderer.setPixelRatio(1); renderer.setSize(width, height, false); camera.aspect = width / height; aim(camera, cam); renderer.render(scene, camera);
  const blob = await canvasBlob(renderer.domElement);
  renderer.setPixelRatio(keep.pr); renderer.setSize(keep.size.x, keep.size.y, false); camera.aspect = keep.aspect; camera.position.copy(keep.pos); camera.quaternion.copy(keep.q); camera.fov = keep.fov; camera.updateProjectionMatrix();
  return blob;
}

/** Equirectangular 360 x 180 panorama (2:1) from a cube capture at pos; centre of the image looks along look_deg. */
export async function renderPanorama(renderer, scene, pos, { width = 4096, look_deg = 90 } = {}) {
  const size = Math.min(2048, renderer.capabilities.maxCubemapSize || 2048, Math.pow(2, Math.ceil(Math.log2(width / 3))));
  const crt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
  const cube = new THREE.CubeCamera(0.05, 5000, crt); cube.position.set(...pos); scene.add(cube);
  // The cube faces are the world axes, whatever the up convention, so the capture is sampled with world directions.
  cube.updateMatrixWorld(true); cube.update(renderer, scene); scene.remove(cube);
  const H = width / 2;
  const mat = new THREE.ShaderMaterial({ uniforms: { cube: { value: crt.texture }, yaw: { value: (look_deg * Math.PI) / 180 } }, depthTest: false,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `uniform samplerCube cube; uniform float yaw; varying vec2 vUv;
      void main(){ float lon = yaw - (vUv.x - 0.5) * 6.2831853; float lat = (vUv.y - 0.5) * 3.1415927;
        vec3 w = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)); // world direction, z up
        gl_FragColor = textureCube(cube, w); // render-target cube maps are not mirrored (three's flipEnvMap = 1)
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
  // Draw to the canvas itself so the renderer's tone mapping and sRGB output apply exactly as in the viewport.
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); quad.frustumCulled = false; const s2 = new THREE.Scene(); s2.add(quad); const oc = new THREE.Camera();
  const keep = { size: renderer.getSize(new THREE.Vector2()), pr: renderer.getPixelRatio() };
  renderer.setPixelRatio(1); renderer.setSize(width, H, false); renderer.render(s2, oc); const blob = await canvasBlob(renderer.domElement, "image/jpeg", 0.92);
  renderer.setPixelRatio(keep.pr); renderer.setSize(keep.size.x, keep.size.y, false); crt.dispose(); mat.dispose();
  return blob;
}

/** Video of a moving shot. MP4 (H.264) through WebCodecs where the browser has it, else WebM with MediaRecorder. */
export async function renderVideo(renderer, scene, camera, shot, { width = 1280, height = 720, fps = 30, onProgress = () => {} } = {}) {
  const n = frameCount(shot, fps); const keep = { size: renderer.getSize(new THREE.Vector2()), pr: renderer.getPixelRatio(), aspect: camera.aspect };
  renderer.setPixelRatio(1); renderer.setSize(width, height, false); camera.aspect = width / height;
  const restore = () => { renderer.setPixelRatio(keep.pr); renderer.setSize(keep.size.x, keep.size.y, false); camera.aspect = keep.aspect; camera.updateProjectionMatrix(); };
  const frame = (i) => { aim(camera, cameraAt(shot, (i / (n - 1)) * shot.duration)); renderer.render(scene, camera); };
  try {
    if ("VideoEncoder" in window) {
      const { Muxer, ArrayBufferTarget } = await import("https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/+esm");
      const codec = "avc1.640028"; const sup = await VideoEncoder.isConfigSupported({ codec, width, height, bitrate: 12e6, framerate: fps });
      if (sup.supported) {
        const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: "avc", width, height, frameRate: fps }, fastStart: "in-memory" });
        const enc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { throw e; } }); enc.configure({ codec, width, height, bitrate: 12e6, framerate: fps });
        for (let i = 0; i < n; i++) { frame(i); const vf = new VideoFrame(renderer.domElement, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) }); enc.encode(vf, { keyFrame: i % (fps * 2) === 0 }); vf.close(); if (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5)); onProgress(i + 1, n); }
        await enc.flush(); muxer.finalize(); return { blob: new Blob([muxer.target.buffer], { type: "video/mp4" }), ext: "mp4" };
      }
    }
    // fallback: record the canvas in real time, one frame per 1/fps second
    const stream = renderer.domElement.captureStream(0); const track = stream.getVideoTracks()[0]; const rec = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm", videoBitsPerSecond: 12e6 });
    const parts = []; rec.ondataavailable = (e) => e.data.size && parts.push(e.data); const done = new Promise((ok) => (rec.onstop = ok)); rec.start();
    for (let i = 0; i < n; i++) { frame(i); track.requestFrame?.(); onProgress(i + 1, n); await new Promise((r) => setTimeout(r, 1000 / fps)); }
    rec.stop(); await done; return { blob: new Blob(parts, { type: "video/webm" }), ext: "webm" };
  } finally { restore(); }
}

/** A single HTML file that opens the model anywhere: orbit, the saved shots as buttons, sun from the look. */
export async function interactiveHtml(sceneJson, shots, look, title = "BIMja model") {
  const lib = await (await fetch(new URL("./scene3d.js", import.meta.url))).text(); const shotsLib = await (await fetch(new URL("./shots.js", import.meta.url))).text();
  const esc = (s) => s.replace(/</g, "\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title.replace(/[<&]/g, "")}</title>
<style>html,body{margin:0;height:100%;background:#20262f;color:#e9edf2;font:14px system-ui,sans-serif}canvas{display:block}#bar{position:fixed;left:12px;bottom:12px;display:flex;gap:6px;flex-wrap:wrap}button{font:inherit;background:#2e3644;color:#e9edf2;border:1px solid #4a5568;border-radius:6px;padding:6px 10px;cursor:pointer}button:focus-visible{outline:2px solid #f0b25a}#t{position:fixed;left:12px;top:10px;opacity:.85}</style>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script></head>
<body><div id="t">${title.replace(/[<&]/g, "")} — drag to orbit, scroll to zoom. Made with BIMja Render.</div><div id="bar"></div>
<script type="module">
${lib.replace(/^import .*$/gm, "")}
${shotsLib.replace(/^import .*$/gm, "")}
import * as THREE from "three"; import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const SCENE = ${esc(JSON.stringify(sceneJson))}; const SHOTS = ${esc(JSON.stringify(shots))}; const LOOK = ${esc(JSON.stringify(look))};
const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(2, devicePixelRatio)); document.body.prepend(renderer.domElement);
const scene = new THREE.Scene(); const root = buildBimjaScene(SCENE); scene.add(root); const bb = designBBox(root); const env = addEnvironment(scene, renderer, bb); env.update(LOOK);
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 20000); const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
const go = (c) => { aim(camera, c); controls.target.set(...c.target); controls.update(); };
const first = SHOTS.find((s) => s.kind !== "panorama") || autoShots(bb)[0]; go(cameraAt(first, 0));
for (const s of SHOTS.filter((s) => s.kind !== "panorama")) { const b = document.createElement("button"); b.textContent = s.name || s.kind; b.onclick = () => go(cameraAt(s, 0)); document.getElementById("bar").append(b); }
const size = () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }; addEventListener("resize", size); size();
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
</script></body></html>`;
}

// The Earth behind the model, for the site introduction: while an intro clip is shown, the picture behind the model is
// the globe as the camera sees it from where it is (space, then the sky and the ground to the horizon). It is drawn by one
// shader on a picture of its own that becomes the scene's background, so it needs no huge geometry and is never in the
// way of the model's own drawing. The land is Natural Earth's 1:110m outline (public domain), kept in the studio: nothing
// is fetched, and the site's location never leaves this PC. MIT licence, see LICENSE.
import * as THREE from "three";
import { renderer, scene, camera, state, backdropOver, applyDisplay, dirty } from "./render-studio.js";
import { LAND } from "./globe-land.js"; import { siteFrame, EARTH_R } from "./globe.js";

let texture = null, target = null, quad = null, on = null, last = ""; const sizes = new Set(); /* the picture sizes the Earth was drawn at: a film frame has its own */
/** The Earth as a flat picture (longitude across, latitude up): sea, land, a line every 15 degrees. Drawn once. */
function earthTexture() {
  if (texture) return texture; const W = 4096, H = 2048, c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d"), x = (lon) => ((lon + 180) / 360) * W, y = (lat) => ((90 - lat) / 180) * H;
  const sea = g.createLinearGradient(0, 0, 0, H); sea.addColorStop(0, "#2b4a6b"); sea.addColorStop(0.5, "#1f456e"); sea.addColorStop(1, "#2b4a6b"); g.fillStyle = sea; g.fillRect(0, 0, W, H);
  g.beginPath(); for (const r of LAND) { for (let i = 0; i < r.length; i += 2) { if (i) g.lineTo(x(r[i] / 100), y(r[i + 1] / 100)); else g.moveTo(x(r[i] / 100), y(r[i + 1] / 100)); } g.closePath(); }
  const land = g.createLinearGradient(0, 0, 0, H); for (const [at, col] of [[0, "#e9eef2"], [0.1, "#aab59e"], [0.2, "#7f8f68"], [0.38, "#a59a72"], [0.5, "#6f8a5a"], [0.62, "#a59a72"], [0.8, "#8a9474"], [0.86, "#e9eef2"], [1, "#f4f7f9"]]) land.addColorStop(at, col); g.fillStyle = land; g.fill(); g.strokeStyle = "rgba(20,35,50,.55)"; g.lineWidth = 1.2; g.stroke();
  g.strokeStyle = "rgba(255,255,255,.08)"; g.lineWidth = 1; g.beginPath(); for (let lon = -180; lon <= 180; lon += 15) { g.moveTo(x(lon), 0); g.lineTo(x(lon), H); } for (let lat = -75; lat <= 75; lat += 15) { g.moveTo(0, y(lat)); g.lineTo(W, y(lat)); } g.stroke();
  texture = new THREE.CanvasTexture(c); texture.colorSpace = THREE.SRGBColorSpace; texture.wrapS = THREE.RepeatWrapping; texture.generateMipmaps = false; texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter; return texture;
}
const FRAG = `
precision highp float; varying vec2 vNdc; uniform sampler2D uEarth; uniform mat4 uInvProj; uniform mat3 uRay; uniform vec3 uEye, uSite, uGround, uSky; uniform float uC, uAlt;
const float PI = 3.141592653589793;
void main() {
  vec4 v = uInvProj * vec4(vNdc, 1.0, 1.0); vec3 d = normalize(uRay * (v.xyz / v.w)); float b = dot(uEye, d), disc = b * b - uC, air = exp(-uAlt / 30000.0);
  /* above the horizon: space, with a thin band of air along the edge of the Earth; low down, the sky */
  float pass = sqrt(max(0.0, dot(uEye, uEye) - b * b)) - 1.0; float rim = b < 0.0 ? exp(-max(pass, 0.0) / 0.012) : 0.0; float up = clamp(dot(d, normalize(uEye)), 0.0, 1.0);
  vec3 space = vec3(0.004, 0.006, 0.012) + vec3(0.25, 0.45, 0.85) * rim * 0.8, sky = mix(vec3(0.72, 0.8, 0.9), uSky, pow(up, 0.5)), col = mix(space, sky, air); float edge = clamp(disc / max(fwidth(disc), 1e-12), 0.0, 1.0);
  if (disc > 0.0 && b < 0.0) { float t = -b - sqrt(disc); vec3 p = normalize(uEye + d * t); vec2 uv = vec2(atan(p.y, p.x) / (2.0 * PI) + 0.5, asin(clamp(p.z, -1.0, 1.0)) / PI + 0.5); vec3 earth = texture2D(uEarth, uv).rgb;
    earth = mix(earth, uGround, smoothstep(400000.0, 20000.0, uAlt)); /* close to the ground the map is too coarse to mean anything: the studio's own ground colour */
    float facing = clamp(dot(p, -d), 0.0, 1.0), haze = pow(1.0 - facing, 3.0); earth = mix(earth, mix(vec3(0.45, 0.62, 0.9), vec3(0.72, 0.8, 0.9), air), haze * 0.75);
    float ang = length(p - uSite), r0 = max(uAlt, 1.0) * 0.03 / ${EARTH_R.toFixed(1)}, ring = smoothstep(0.2, 0.0, abs(ang / r0 - 1.0)) + smoothstep(0.22, 0.12, ang / r0); earth = mix(earth, vec3(0.94, 0.35, 0.05), clamp(ring, 0.0, 1.0) * smoothstep(8000.0, 60000.0, uAlt)); /* the site: a dot in a ring, until the model itself can be seen */
    col = mix(col, earth, edge); }
  gl_FragColor = vec4(col, 1.0);
}`;
function build() {
  if (quad) return; const mat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, uniforms: { uEarth: { value: earthTexture() }, uInvProj: { value: new THREE.Matrix4() }, uRay: { value: new THREE.Matrix3() }, uEye: { value: new THREE.Vector3() }, uSite: { value: new THREE.Vector3() }, uGround: { value: new THREE.Color(0x6f7a5c) }, uSky: { value: new THREE.Color(0.35, 0.55, 0.9) }, uC: { value: 0 }, uAlt: { value: 0 } },
    vertexShader: "varying vec2 vNdc; void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: FRAG });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); mesh.frustumCulled = false; quad = { scene: new THREE.Scene(), cam: new THREE.Camera(), mat }; quad.scene.add(mesh); target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
}
const _size = new THREE.Vector2(), _rot = new THREE.Matrix4();
/** What the shader needs for a camera: its place and its rays in the Earth's own frame. Plain numbers, so it can be checked. */
export function globeView(intro, cam = camera) {
  const f = siteFrame(intro.lat, intro.lon), n = ((intro.north || 0) * Math.PI) / 180, cs = Math.cos(n), sn = Math.sin(n), col = (a, b, c) => [0, 1, 2].map((i) => a * f.east[i] + b * f.north[i] + c * f.up[i]);
  const X = col(cs, -sn, 0), Y = col(0, 0, 1), Z = col(-sn, -cs, 0); /* the view's x, y (up) and z axes as directions on the Earth: the model's y is the view's -z */ const s = intro.site || [0, 0, 0], p = cam.position, rel = [p.x - s[0], p.y - s[2], p.z + s[1]];
  const eye = [0, 1, 2].map((i) => f.up[i] + (X[i] * rel[0] + Y[i] * rel[1] + Z[i] * rel[2]) / EARTH_R), len = Math.hypot(...eye); return { eye, site: f.up, altitude_m: (len - 1) * EARTH_R, c: len * len - 1, axes: [X, Y, Z] };
}
function draw(cam) {
  if (!on) return; renderer.getDrawingBufferSize(_size); const key = `${_size.x}x${_size.y}|${cam.matrixWorld.elements.join(",")}|${cam.projectionMatrix.elements.join(",")}`; if (key === last) return; last = key; if (target.width !== _size.x || target.height !== _size.y) { target.setSize(_size.x, _size.y); sizes.add(`${_size.x}x${_size.y}`); if (sizes.size > 40) sizes.clear(); }
  const v = globeView(on, cam), U = quad.mat.uniforms, [X, Y, Z] = v.axes; U.uEye.value.set(...v.eye); U.uSite.value.set(...v.site); U.uC.value = v.c; U.uAlt.value = Math.max(0, v.altitude_m); U.uInvProj.value.copy(cam.projectionMatrixInverse);
  _rot.extractRotation(cam.matrixWorld); const r = _rot.elements, R = [[r[0], r[1], r[2]], [r[4], r[5], r[6]], [r[8], r[9], r[10]]]; /* the camera's axes in the view */ const m = R.map((a) => [0, 1, 2].map((i) => X[i] * a[0] + Y[i] * a[1] + Z[i] * a[2])); U.uRay.value.set(m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]);
  const was = renderer.getRenderTarget(), auto = renderer.autoClear; renderer.autoClear = true; renderer.setRenderTarget(target); renderer.render(quad.scene, quad.cam); renderer.setRenderTarget(was); renderer.autoClear = auto;
}
/** Show the Earth behind the model for this intro ({ lat, lon, north, site }), or put the studio's own sky back (null). */
export function setGlobe(intro) {
  if (!intro === !on && (!intro || (intro.lat === on.lat && intro.lon === on.lon && (intro.north || 0) === (on.north || 0)))) { if (intro) on = intro; return; } if (intro) { build(); on = intro; last = ""; } else on = null; apply();
}
let over = null; /* the live globe (render-earth.js), when it is on: it is the picture behind the model, also during an intro */
function apply() { if (over) { backdropOver.texture = over.texture; scene.onBeforeRender = (r, s, cam) => over.draw(cam); } else if (on) { backdropOver.texture = target.texture; scene.onBeforeRender = (r, s, cam) => draw(cam); } else { backdropOver.texture = null; scene.onBeforeRender = () => {}; } applyDisplay(); dirty(); }
/** Another picture of the Earth behind the model ({ texture, draw(camera) }), in place of the stylised one; null takes it away. */
export function setOver(o) { over = o; apply(); }
export const globeOn = () => on;
window.bimjaGlobe = { setGlobe, globeOn, globeView, sizes: () => [...sizes] };

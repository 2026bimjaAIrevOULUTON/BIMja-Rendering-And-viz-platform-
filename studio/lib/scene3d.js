// Builds a three.js scene from a BIMja render scene (format "bimja-render-scene": metres, z up) or a glTF/GLB file,
// with a sun, sky and ground for realtime previews. Self-contained (imports only three) so the interactive-viewer
// export can inline it.
import * as THREE from "three";

export const MATERIAL_COLOURS = { glass: "#9fb8c8", marble: "#efeae0", stone: "#d8cfbe", sandstone: "#b46a4e", concrete: "#b9b5ad", steel: "#c4c8cc", brick: "#9a5a44", timber: "#9c7350", grass: "#5f7d45", water: "#3f6f86", bronze: "#c9a44c" };
const guessColour = (e, p) => { if (e.color) return e.color; const m = `${p.material || e.material || ""}`.toLowerCase(); for (const [k, c] of Object.entries(MATERIAL_COLOURS)) if (m.includes(k)) return c; return "#d9d6cf"; };

function newell(pts) { const n = [0, 0, 0]; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); } const l = Math.hypot(...n) || 1; return n.map((x) => x / l); }
/** Triangulate one planar polygon face (may be concave) into vertex positions. */
function triangulate(face, V, out) {
  if (face.length === 3) { for (const i of face) out.push(...V[i]); return; }
  const pts = face.map((i) => V[i]); const n = newell(pts); const ax = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2;
  const [u, v] = [0, 1, 2].filter((k) => k !== ax); const flip = ax === 1 ? n[ax] > 0 : n[ax] < 0; // (u, v) is right-handed about +ax except for y
  const c2 = pts.map((p) => new THREE.Vector2(p[u], flip ? -p[v] : p[v]));
  const tris = THREE.ShapeUtils.triangulateShape(c2, []);
  for (const [a, b, c] of tris) { const area = (c2[b].x - c2[a].x) * (c2[c].y - c2[a].y) - (c2[c].x - c2[a].x) * (c2[b].y - c2[a].y);
    for (const k of area > 0 ? [a, b, c] : [a, c, b]) out.push(...pts[k]); }
}
/** Flat-or-smooth normals: vertices shared across faces within `crease` degrees are smoothed (domes, columns). */
function creased(geom, creaseDeg = 32) {
  const pos = geom.getAttribute("position"); const n = pos.count; const fn = []; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) { a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2); const f = new THREE.Vector3().subVectors(c, b).cross(new THREE.Vector3().subVectors(a, b)).normalize(); fn.push(f, f, f); }
  const key = (i) => `${Math.round(pos.getX(i) * 1000)},${Math.round(pos.getY(i) * 1000)},${Math.round(pos.getZ(i) * 1000)}`; const groups = new Map();
  for (let i = 0; i < n; i++) { const k = key(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const cos = Math.cos((creaseDeg * Math.PI) / 180); const nor = new Float32Array(n * 3);
  for (const idx of groups.values()) for (const i of idx) { const s = new THREE.Vector3(); for (const j of idx) if (fn[i].dot(fn[j]) >= cos) s.add(fn[j]); s.normalize(); nor.set([s.x, s.y, s.z], i * 3); }
  geom.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); return geom;
}

/** Group of meshes for a BIMja render scene; userData carries the element id, name, IFC class. */
export function buildBimjaScene(scene, { material = (col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.72, metalness: 0 }) } = {}) {
  const root = new THREE.Group(); root.name = scene.project || "BIMja scene"; const mats = new Map();
  for (const e of scene.elements || []) for (const p of e.parts || []) {
    // Navisworks linework (issue #10): line segments and points are drawn as lines and dots, not dropped.
    if (p.edges?.length || p.points?.length) { const col = guessColour(e, p); const ud = { id: e.id, name: e.name, ifc_class: e.ifc_class, discipline: e.discipline, linework: true };
      if (p.edges?.length) { const lp = []; for (const [a, b] of p.edges) if (p.verts[a] && p.verts[b]) lp.push(...p.verts[a], ...p.verts[b]);
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(lp, 3)); const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col })); l.userData = ud; root.add(l); }
      if (p.points?.length) { const pp = []; for (const i of p.points) if (p.verts[i]) pp.push(...p.verts[i]);
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pp, 3)); const d = new THREE.Points(g, new THREE.PointsMaterial({ color: col, size: 6, sizeAttenuation: false })); d.userData = ud; root.add(d); } }
    const out = []; for (const f of p.faces || []) if (f.length >= 3) triangulate(f, p.verts, out);
    if (!out.length) continue; const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(out, 3)); creased(g);
    const col = guessColour(e, p); const glassy = /glass/i.test(p.material || e.material || ""); const k = col + (glassy ? "g" : "");
    if (!mats.has(k)) { const m = material(col); if (glassy) { m.transparent = true; m.opacity = 0.45; m.roughness = 0.08; m.metalness = 0.3; } if (/bronze|gold|brass/i.test(p.material || e.material || "")) { m.metalness = 0.85; m.roughness = 0.3; } mats.set(k, m); }
    const mesh = new THREE.Mesh(g, mats.get(k)); mesh.castShadow = !glassy; mesh.receiveShadow = true; mesh.userData = { id: e.id, name: e.name, ifc_class: e.ifc_class, discipline: e.discipline }; root.add(mesh);
  }
  return root;
}

/** Bounding box of design elements (site/context layers L and C ignored when others exist): [x0,y0,z0,x1,y1,z1]. */
export function designBBox(root) {
  const box = new THREE.Box3(); const des = root.children.filter((m) => !["L", "C"].includes(m.userData.discipline)); for (const m of des.length ? des : root.children) box.expandByObject(m);
  if (box.isEmpty()) box.expandByObject(root); return [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].map((n) => Math.round(n * 100) / 100);
}

/** Sky dome, sun with shadows, fill light, ground. Returns {update(look), sun}. */
export function addEnvironment(scene, renderer, bbox) {
  const [x0, y0, z0, x1, y1, z1] = bbox; const span = Math.max(x1 - x0, y1 - y0, z1 - z0, 10); const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const skyGeo = new THREE.SphereGeometry(span * 30, 32, 16); const skyMat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: { top: { value: new THREE.Color("#6f9fd6") }, horizon: { value: new THREE.Color("#dfe7ee") }, ground: { value: new THREE.Color("#8d8a82") }, sunDir: { value: new THREE.Vector3(0, 0, 1) }, sunCol: { value: new THREE.Color("#fff3e2") } },
    vertexShader: "varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: "uniform vec3 top, horizon, ground, sunDir, sunCol; varying vec3 vD; void main(){ float h = vD.z; vec3 c = h > 0.0 ? mix(horizon, top, pow(clamp(h,0.0,1.0), 0.55)) : mix(horizon, ground, clamp(-h*6.0,0.0,1.0)); float s = max(dot(normalize(vD), normalize(sunDir)), 0.0); c += sunCol * (pow(s, 900.0) * 6.0 + pow(s, 12.0) * 0.18); gl_FragColor = vec4(c, 1.0); }" });
  const sky = new THREE.Mesh(skyGeo, skyMat); sky.position.set(cx, cy, 0); sky.frustumCulled = false; scene.add(sky);
  const hemi = new THREE.HemisphereLight("#dfe9f5", "#7a6f60", 0.9); hemi.position.set(0, 0, 1); scene.add(hemi);
  const sun = new THREE.DirectionalLight("#fff3e2", 2.6); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  const sc = sun.shadow.camera; const r = span * 0.9; sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r; sc.near = 0.5; sc.far = span * 6; scene.add(sun, sun.target); sun.target.position.set(cx, cy, z0);
  const hasGround = scene.children.some((o) => o.isGroup && o.children.some((m) => m.userData.discipline === "L"));
  if (!hasGround) { const g = new THREE.Mesh(new THREE.CircleGeometry(span * 6, 64), new THREE.MeshStandardMaterial({ color: "#9a968c", roughness: 1 })); g.position.set(cx, cy, z0 - 0.01); g.receiveShadow = true; g.name = "ground (studio)"; scene.add(g); }
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const update = (look) => {
    const s = new THREE.Vector3(...(look.sun || [0.4, -0.6, 0.6])).normalize(); const day = Math.max(0, s.z);
    sun.position.set(cx + s.x * span * 2, cy + s.y * span * 2, z0 + s.z * span * 2); sun.intensity = s.z > -0.02 ? (look.sun_strength ?? 2) * 1.3 : 0; sun.color.set(look.sun_color || "#fff3e2");
    skyMat.uniforms.sunDir.value.copy(s); skyMat.uniforms.sunCol.value.set(look.sun_color || "#fff3e2");
    const warm = 1 - Math.min(1, day * 3); skyMat.uniforms.top.value.set("#5f90cc").lerp(new THREE.Color("#2d3f66"), warm * 0.6); skyMat.uniforms.horizon.value.set("#dfe7ee").lerp(new THREE.Color(look.sun_color || "#ffb070"), warm * 0.55);
    hemi.intensity = 0.35 + 1.4 * (look.sky?.strength ?? 0.4); renderer.toneMappingExposure = Math.pow(2, look.exposure ?? 0) * (day < 0.02 ? 0.35 : 1);
  };
  return { update, sun, sky };
}

/** Point a z-up camera at a shot camera {pos, target, fov}. */
export function aim(camera, c) { camera.up.set(0, 0, 1); camera.position.set(...c.pos); camera.fov = c.fov ?? 40; camera.lookAt(...c.target); camera.updateProjectionMatrix(); }

// In-app 360 viewer for equirectangular images (browser or Blender panoramas): drag to look around, scroll to zoom.
import * as THREE from "three";
export function openPanorama(container, url) {
  const renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.outputColorSpace = THREE.SRGBColorSpace; container.replaceChildren(renderer.domElement);
  const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100);
  const tex = new THREE.TextureLoader().load(url, () => draw()); tex.colorSpace = THREE.SRGBColorSpace;
  const geo = new THREE.SphereGeometry(10, 64, 32); geo.scale(-1, 1, 1); scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex })));
  let lon = 180, lat = 0, drag = null; // lon 180 looks at the centre of the image (three maps u = 0.5 to -x)
  const draw = () => { const w = container.clientWidth, h = container.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
    const phi = THREE.MathUtils.degToRad(90 - lat), th = THREE.MathUtils.degToRad(lon); camera.lookAt(Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)); renderer.render(scene, camera); };
  const el = renderer.domElement; el.style.cursor = "grab"; el.tabIndex = 0; el.setAttribute("aria-label", "360 panorama. Drag or use the arrow keys to look around.");
  el.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY, lon, lat }; el.setPointerCapture(e.pointerId); el.style.cursor = "grabbing"; };
  el.onpointermove = (e) => { if (!drag) return; const k = camera.fov / el.clientHeight; lon = drag.lon - (e.clientX - drag.x) * k; lat = Math.max(-85, Math.min(85, drag.lat + (e.clientY - drag.y) * k)); draw(); };
  el.onpointerup = () => { drag = null; el.style.cursor = "grab"; };
  el.onwheel = (e) => { e.preventDefault(); camera.fov = Math.max(30, Math.min(100, camera.fov + e.deltaY * 0.05)); camera.updateProjectionMatrix(); draw(); };
  el.onkeydown = (e) => { const d = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] }[e.key]; if (d) { lon += d[0]; lat = Math.max(-85, Math.min(85, lat + d[1])); draw(); e.preventDefault(); } };
  const ro = new ResizeObserver(draw); ro.observe(container);
  return { close: () => { ro.disconnect(); renderer.dispose(); tex.dispose(); container.replaceChildren(); } };
}

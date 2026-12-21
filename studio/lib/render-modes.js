// How the rendering studio's display styles are drawn (three.js): outlines found in the picture itself, the materials of
// the White model, Hidden line and X-ray styles, and the averaging that sharpens the picture once the camera rests.
// The styles themselves are data in display-styles.js; render-studio.js wires this to the view.
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { lineTaps, linePixels } from "./display-styles.js";

const QUAD_VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

/**
 * Outlines, drawn over the picture. The scene is drawn once more as surface directions and depth (no materials, no light);
 * a pixel gets a line where its neighbour is
 *   - another object in front of or behind it: the neighbour lies off the pixel's own surface by more than a share of the
 *     distance to the camera, so a step of a few centimetres shows nearby and only large steps show far away;
 *   - the same object turning a corner: the two surface directions differ by more than about 30 degrees.
 * Lines inside the model fade (never to nothing) with distance: corners where a pixel covers more than a few centimetres,
 * steps where it covers more than about 15, so a far, busy model reads as grey tone instead of turning black. The model's
 * outline against the sky keeps its full weight.
 * Comparing against the surface (a plane through the pixel) instead of plain depth keeps floors and walls seen at a flat
 * angle free of false lines. hide(): called before that extra drawing, returns a function that undoes it (the sky, glass
 * and the selection are left out, so lines show through glass).
 */
export class EdgePass extends Pass {
  constructor(scene, camera, { hide = null } = {}) {
    super(); this.scene = scene; this.camera = camera; this.hide = hide; this.width = 1; this.height = 1;
    this.normals = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: new THREE.DepthTexture(1, 1) });
    this.normalMaterial = new THREE.MeshNormalMaterial({ blending: THREE.NoBlending, side: THREE.DoubleSide });
    this.material = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tDiffuse: { value: null }, tNormal: { value: this.normals.texture }, tDepth: { value: this.normals.depthTexture }, uProjInv: { value: new THREE.Matrix4() }, uSize: { value: new THREE.Vector2(1, 1) },
        uTaps: { value: new THREE.Vector2(0, 1) }, uColor: { value: new THREE.Vector3(0, 0, 0) }, uStrength: { value: 1 }, uPixel: { value: 0.001 }, uNear: { value: 0.1 }, uStep: { value: 0.003 } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform sampler2D tNormal; uniform sampler2D tDepth; uniform mat4 uProjInv; uniform vec2 uSize; uniform vec2 uTaps;
        uniform vec3 uColor; uniform float uStrength; uniform float uPixel; uniform float uNear; uniform float uStep; varying vec2 vUv;
        vec3 viewPos(ivec2 p, float depth) { vec4 v = uProjInv * vec4((vec2(p) + 0.5) / uSize * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); return v.xyz / v.w; }
        void main() {
          vec4 base = texture2D(tDiffuse, vUv); ivec2 size = ivec2(uSize); ivec2 p = clamp(ivec2(gl_FragCoord.xy), ivec2(0), size - 1);
          float d0 = texelFetch(tDepth, p, 0).r; bool sky0 = d0 >= 1.0; vec3 n0 = normalize(texelFetch(tNormal, p, 0).xyz * 2.0 - 1.0); vec3 p0 = viewPos(p, d0);
          int lo = int(uTaps.x), hi = int(uTaps.y); float outer = 0.0, edge = 0.0, crease = 0.0;
          for (int axis = 0; axis < 2; axis++) for (int i = -2; i <= 2; i++) {
            if (i == 0 || i < lo || i > hi) continue;
            ivec2 q = clamp(p + (axis == 0 ? ivec2(i, 0) : ivec2(0, i)), ivec2(0), size - 1);
            float d1 = texelFetch(tDepth, q, 0).r; bool sky1 = d1 >= 1.0;
            if (sky0 != sky1) { outer = 1.0; continue; } if (sky0) continue;
            vec3 n1 = normalize(texelFetch(tNormal, q, 0).xyz * 2.0 - 1.0); vec3 p1 = viewPos(q, d1);
            float off = max(abs(dot(n0, p1 - p0)), abs(dot(n1, p0 - p1))); float z = min(-p0.z, -p1.z);
            float least = max(uStep * z, z * z / uNear * 3.0e-7); // never finer than the depth buffer can tell apart
            edge = max(edge, smoothstep(least, least * 2.0, off));
            crease = max(crease, smoothstep(0.12, 0.3, 1.0 - dot(n0, n1)));
          }
          if (!sky0) { float m = -p0.z * uPixel; edge *= mix(1.0, 0.5, smoothstep(0.15, 1.2, m)); crease *= mix(1.0, 0.35, smoothstep(0.05, 0.4, m)); } // m: metres a pixel covers there
          gl_FragColor = vec4(mix(base.rgb, uColor, max(outer, max(edge, crease)) * uStrength), base.a);
        }` });
    this.quad = new FullScreenQuad(this.material); this._clear = new THREE.Color();
  }
  /** color: linear [r, g, b]; strength 0..1; width: the Display setting (pixels in a Full HD picture). */
  setLine({ color, strength, width }) { const u = this.material.uniforms; if (color) u.uColor.value.set(color[0], color[1], color[2]); if (strength != null) u.uStrength.value = strength; if (width != null) { this.width = width; this._taps(); } }
  _taps() { const t = lineTaps(linePixels(this.width, this.height)); this.material.uniforms.uTaps.value.set(t.lo, t.hi); }
  setSize(width, height) { const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height)); this.normals.setSize(w, h); this.material.uniforms.uSize.value.set(w, h); this.height = h; this._taps(); }
  render(renderer, writeBuffer, readBuffer) {
    const { scene, camera } = this; const undo = this.hide ? this.hide() : null; const background = scene.background, override = scene.overrideMaterial, auto = renderer.autoClear;
    renderer.getClearColor(this._clear); const alpha = renderer.getClearAlpha();
    try {
      scene.background = null; scene.overrideMaterial = this.normalMaterial; renderer.setRenderTarget(this.normals); renderer.autoClear = false; renderer.setClearColor(0x7f7fff, 1); renderer.clear(); renderer.render(scene, camera);
    } finally { scene.background = background; scene.overrideMaterial = override; renderer.autoClear = auto; renderer.setClearColor(this._clear, alpha); if (undo) undo(); }
    const u = this.material.uniforms; u.tDiffuse.value = readBuffer.texture; u.uProjInv.value.copy(camera.projectionMatrixInverse); u.uNear.value = camera.near;
    u.uPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / this.height; // metres a pixel covers at one metre
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer); this.quad.render(renderer);
  }
  dispose() { this.normals.dispose(); this.normalMaterial.dispose(); this.material.dispose(); }
}

/**
 * Averages finished pictures on the graphics card: add() blends picture k in at 1/k, so after n pictures every one counts
 * the same. Pictures drawn with the camera shifted inside a pixel average to clean edges; pictures lit from different points
 * of the sun's disc average to soft shadows. show() puts the average on screen.
 */
export class Accumulator {
  constructor() {
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }); this.count = 0; this._size = new THREE.Vector2();
    const frag = (alpha) => `uniform sampler2D tDiffuse; uniform float weight; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb, ${alpha}); }`;
    this.blend = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, weight: { value: 1 } }, vertexShader: QUAD_VERTEX, fragmentShader: frag("weight"), transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    this.copy = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: this.target.texture }, weight: { value: 1 } }, vertexShader: QUAD_VERTEX, fragmentShader: frag("1.0"), depthTest: false, depthWrite: false, toneMapped: false }));
  }
  reset() { this.count = 0; }
  /** Blend one finished picture (a texture the size of the canvas, already in display colours) into the average. */
  add(renderer, texture) {
    renderer.getDrawingBufferSize(this._size); if (this.target.width !== this._size.x || this.target.height !== this._size.y) { this.target.setSize(this._size.x, this._size.y); this.count = 0; }
    const auto = renderer.autoClear; renderer.autoClear = false; const u = this.blend.material.uniforms; u.tDiffuse.value = texture; u.weight.value = 1 / (this.count + 1);
    renderer.setRenderTarget(this.target); this.blend.render(renderer); renderer.autoClear = auto; this.count++;
  }
  /** Draw the average on the canvas. */
  show(renderer) { renderer.setRenderTarget(null); this.copy.render(renderer); }
  dispose() { this.target.dispose(); this.blend.material.dispose(); this.copy.material.dispose(); }
}

/**
 * Hidden line's paper: white where the sun reaches, a light grey where it does not (a face turned away from the sun, or in
 * another part's shadow), and nothing else: no shading by angle, no colour. With the outlines over it this is a shadow
 * drawing. Made from three.js' own shadow-only material so that it reads the sun's shadow map exactly as the lit materials do;
 * if a later three.js words that material differently, the paper is plain white (lines only).
 */
function paperMaterial() {
  const C = THREE.ShaderChunk; const head = "uniform vec3 color;\nuniform float opacity;", out = "gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );", main = "void main() {", end = "#include <shadowmap_vertex>";
  if (!C.shadow_frag?.includes(head) || !C.shadow_frag.includes(out) || !C.shadow_vert?.includes(main) || !C.shadow_vert.includes(end)) return new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, fog: false });
  return new THREE.ShaderMaterial({ lights: true, fog: false, toneMapped: false, side: THREE.DoubleSide, clipping: true, // clipping: the section box cuts it like the lit materials
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, { uLit: { value: new THREE.Color(0xffffff) }, uShade: { value: new THREE.Color(0xd3d8de) } }]),
    vertexShader: C.shadow_vert.replace(main, `#include <clipping_planes_pars_vertex>\nvarying vec3 vPaperNormal;\n${main}`).replace(end, `${end}\n\tvPaperNormal = transformedNormal;\n\t#include <clipping_planes_vertex>`),
    fragmentShader: C.shadow_frag.replace(head, "uniform vec3 uLit;\nuniform vec3 uShade;\nvarying vec3 vPaperNormal;\n#include <clipping_planes_pars_fragment>").replace(out, `#include <clipping_planes_fragment>
	float lit = getShadowMask();
	#if NUM_DIR_LIGHTS > 0
		vec3 paperNormal = normalize( vPaperNormal ); if ( ! gl_FrontFacing ) paperNormal = - paperNormal;
		lit *= smoothstep( 0.0, 0.1, dot( paperNormal, directionalLights[ 0 ].direction ) );
	#endif
	gl_FragColor = vec4( mix( uShade, uLit, lit ), 1.0 );`) });
}

/**
 * The materials the styles draw with instead of the model's own. drawn(kind, real, overview): the material a part is drawn
 * with in a style, given its real one (glass stays see-through in the white and the line styles). One material per look, so a
 * style change swaps materials and never rebuilds geometry.
 */
export function createStyleMaterials() {
  // White model: a matte off-white, not pure white, so sunlit faces keep their shading instead of burning out. It is lit with
  // a neutral fill and true colours (display-styles.js: ambient, tone), tuned so the sun, the shade and the shadows stand apart.
  const white = new THREE.MeshStandardMaterial({ color: 0xd0cdc8, roughness: 0.96, metalness: 0, side: THREE.DoubleSide }); white.name = "white model";
  const whiteGlass = new THREE.MeshStandardMaterial({ color: 0xc4d2dc, roughness: 0.35, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 0.25 }); whiteGlass.name = "white model glass"; // a faint pane: the sky is not mirrored in it, so a glazed front stays readable
  const whiteGround = new THREE.MeshStandardMaterial({ color: 0xc6c3be, roughness: 1, metalness: 0 });
  const paper = paperMaterial(); paper.name = "paper";
  const paperGlass = new THREE.MeshBasicMaterial({ color: 0xc9dcec, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, fog: false }); paperGlass.name = "paper glass";
  // X-ray: every surface adds a little light, more where it turns away from the eye, so outlines glow and overlaps build up
  const xray = new THREE.ShaderMaterial({ name: "x-ray", transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false, clipping: true,
    uniforms: { uColor: { value: new THREE.Vector3(0.22, 0.56, 1.0) }, uBase: { value: 0.03 }, uRim: { value: 0.34 } },
    vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV;
      #include <clipping_planes_pars_vertex>
      void main() {
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        #include <begin_vertex>
        #include <project_vertex>
        #include <clipping_planes_vertex>
        vN = transformedNormal; vV = -mvPosition.xyz;
      }`,
    fragmentShader: /* glsl */ `uniform vec3 uColor; uniform float uBase; uniform float uRim; varying vec3 vN; varying vec3 vV;
      #include <clipping_planes_pars_fragment>
      void main() {
        #include <clipping_planes_fragment>
        float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(uColor * (uBase + uRim * f * f * f), 1.0); }` });
  const all = { white, whiteGlass, whiteGround, paper, paperGlass, xray };
  return {
    ...all,
    /** The material a part with the real material `real` is drawn with. kind: STYLES[style].materials. overview: the far, whole-model mesh. */
    drawn(kind, real, overview = false) {
      if (kind === "xray") return xray; const glass = !overview && real?.transparent === true;
      if (kind === "white") return glass ? whiteGlass : white; if (kind === "paper") return glass ? paperGlass : paper; return real;
    },
    /** The ground's material in a style (kind: STYLES[style].ground), given the one the person chose; null: no ground. */
    ground(kind, real) { return kind === "none" ? null : kind === "white" ? whiteGround : kind === "paper" ? paper : real; },
    /** The glass of a style that draws glass with one material of its own (left out of the outline drawing), or null. */
    glassOf(kind) { return kind === "white" ? whiteGlass : kind === "paper" ? paperGlass : null; },
    dispose() { for (const m of Object.values(all)) m.dispose(); },
  };
}

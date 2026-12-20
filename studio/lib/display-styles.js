// The rendering studio's display styles (the bar on the view: Realistic, White model, Hidden line, Illustration, X-ray) and
// the numbers behind "the picture sharpens when you stop". Plain data and arithmetic, no three.js: also used by the tests.
// How they are drawn: render-modes.js (outlines, the white, line and x-ray materials, the sharpening); wired in render-studio.js.

/**
 * What each style draws.
 *   materials  "real": the model's materials; "white": matte white, glass clear; "paper": white in the sun and light grey out of it; "xray": see-through glow
 *   sky        the sky is drawn; otherwise `background` (a colour) fills the picture
 *   ground     "real": the ground the person chose; "white": matte white; "paper": white with the sun's shadow on it; "none"
 *   ambient    the light that fills the shade, when the style sets its own (default: AMBIENT, the blue of the sky)
 *   ao         ambient occlusion (the soft dark in corners), in High
 *   shadows    the sun casts shadows
 *   tone       "user": the colour look chosen in Display, with the exposure; "neutral": true colours; "soft": bright sums roll off; "none"
 *   outline    outlines are drawn unless switched off; always: they cannot be switched off (the style is its lines)
 *   line       colour (linear RGB, may exceed 1 in the x-ray glow) and strength of the outlines
 */
export const STYLES = {
  realistic: { name: "Realistic", key: "1", tip: "Materials, sun, sky and shadows. The picture sharpens when you stop moving: soft shadows, clean edges.", materials: "real", sky: true, ground: "real", ao: true, shadows: true, tone: "user", outline: false, line: { color: [0.012, 0.012, 0.014], strength: 0.6 } },
  white: { name: "White model", key: "2", tip: "Everything matte white, glass stays clear: the form and the shadows without the materials.", materials: "white", sky: true, ground: "white", ambient: { env: 0.05, hemi: 1.8, sky: "#ffffff", ground: "#bcbcbc" }, ao: true, shadows: true, tone: "neutral", outline: false, line: { color: [0.03, 0.03, 0.035], strength: 0.7 } },
  hidden: { name: "Hidden line", key: "3", tip: "Black lines on white, with the sun's shadows in light grey: the model as a drawing.", materials: "paper", sky: false, background: "#ffffff", ground: "paper", ao: false, shadows: true, tone: "none", outline: true, always: true, line: { color: [0.006, 0.007, 0.009], strength: 1 } },
  illustration: { name: "Illustration", key: "4", tip: "The materials in true colours with drawn outlines.", materials: "real", sky: true, ground: "real", ao: true, shadows: true, tone: "neutral", outline: true, line: { color: [0.012, 0.009, 0.007], strength: 0.88 } },
  xray: { name: "X-ray", key: "5", tip: "See through the whole model: every part glows, nothing hides what is behind it.", materials: "xray", sky: false, background: "#070b12", ground: "none", ao: false, shadows: false, tone: "soft", outline: true, line: { color: [1.3, 2.1, 2.9], strength: 0.55 } },
};
export const STYLE_ORDER = ["realistic", "white", "hidden", "illustration", "xray"];
/**
 * The fill light of the lit styles: env: how strongly the sky lights the model (it is blue and bright), hemi: an even light
 * from above (sky colour) and below (ground colour). The white model takes a neutral fill instead of the sky's blue, so that
 * white stays white and sun and shade stand apart: its form is the point.
 */
export const AMBIENT = Object.freeze({ env: 0.5, hemi: 0.4, sky: "#cfe3ff", ground: "#6b6450" });
/** Colour looks for the styles that use the person's choice (three.js tone mapping names). */
export const TONES = { agx: "Natural (soft contrast)", aces: "Vivid (film contrast)", neutral: "True colours" };
/** A project saved before the styles existed opens with these: the picture it always had. */
export const DISPLAY_DEFAULTS = Object.freeze({ style: "realistic", outlines: {}, line: 1, soft: 0.8, tone: "agx" });

const clamp = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
/** The display settings of a project, checked: unknown styles and values fall back to the defaults. Always a fresh object. */
export function normalizeDisplay(d) {
  const s = d && typeof d === "object" ? d : {}; const outlines = {};
  if (s.outlines && typeof s.outlines === "object") for (const k of STYLE_ORDER) if (typeof s.outlines[k] === "boolean" && !STYLES[k].always) outlines[k] = s.outlines[k];
  return { style: STYLES[s.style] ? s.style : DISPLAY_DEFAULTS.style, outlines, line: clamp(s.line, 1, 4, DISPLAY_DEFAULTS.line), soft: clamp(s.soft, 0, 3, DISPLAY_DEFAULTS.soft), tone: TONES[s.tone] ? s.tone : DISPLAY_DEFAULTS.tone };
}
/** Are outlines drawn with these settings? */
export function outlineOn(display) { const S = STYLES[display.style] || STYLES.realistic; if (S.always) return true; const own = display.outlines?.[display.style]; return typeof own === "boolean" ? own : S.outline; }

/** How many pictures are averaged once the camera rests, by the Display quality. 0: no sharpening. */
export const refineSamples = (quality) => (quality === "high" ? 16 : quality === "medium" ? 8 : 0);
/** The Halton sequence: evenly spread numbers in 0..1 (index from 1). */
export function halton(i, b) { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }
/** Where picture k of a set is shifted inside its pixel, -0.5..0.5 each way. Picture 0 is not shifted, so sharpening starts from the picture that is on screen. */
export const pixelShift = (k) => (k > 0 ? [halton(k, 2) - 0.5, halton(k, 3) - 0.5] : [0, 0]);
/** Where on the sun's disc picture k takes its light from: a point in the unit circle, spread evenly. Picture 0 is the middle. */
export function sunDisc(k) {
  if (k <= 0) return [0, 0]; const a = 2 * halton(k, 5) - 1, b = 2 * halton(k, 7) - 1; if (a === 0 && b === 0) return [0, 0];
  let r, t; if (Math.abs(a) > Math.abs(b)) { r = a; t = (Math.PI / 4) * (b / a); } else { r = b; t = Math.PI / 2 - (Math.PI / 4) * (a / b); } // squares to circles without bunching (Shirley and Chiu)
  return [r * Math.cos(t), r * Math.sin(t)];
}
/** The sun's disc is narrowed when only a few pictures are averaged, so its shadow edge never shows as separate copies. */
export const softFor = (softDeg, samples) => softDeg * Math.min(1, Math.max(1, samples) / 8);
/** The outline width in pixels of the picture being drawn: the setting is for a Full HD picture and grows with larger ones. */
export const linePixels = (setting, height) => Math.max(1, Math.round(setting * Math.max(1, height / 1080)));
/** Which neighbours a pixel is compared with for a line `px` pixels wide: offsets lo..hi along each axis, without 0. 1 pixel: just the next one. */
export const lineTaps = (px) => { const n = Math.max(1, Math.min(4, Math.round(px))); return { lo: -Math.floor(n / 2), hi: Math.ceil(n / 2) }; };

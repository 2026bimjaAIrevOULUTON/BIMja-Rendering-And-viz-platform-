// Fragments (That Open Company, MIT): the compact binary format the web viewer streams for very large models.
// IFC -> .frag with @thatopen/fragments' IfcImporter, which runs web-ifc (MPL-2.0) in Node.
// Both are optional dependencies: `npm install` adds them; without them everything else in BIMja Render still works.
import { createRequire } from "node:module"; import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
let lib; // cached module or the reason it could not load
async function load() {
  if (lib) return lib;
  try { const FRAGS = await import("@thatopen/fragments"); const wasm = dirname(require.resolve("web-ifc")) + "/"; lib = { FRAGS, wasm }; }
  catch (e) { lib = { error: `Fragments needs the optional packages @thatopen/fragments, three and web-ifc: run \`npm install\` in the BIMja Render folder (${e.code || e.message})` }; }
  return lib;
}
/** True when @thatopen/fragments and web-ifc are installed. */
export async function fragmentsAvailable() { return !(await load()).error; }

/** IFC bytes -> Fragments bytes. Throws with install instructions when the optional packages are missing. */
export async function ifcToFragments(ifcBytes, { onProgress } = {}) {
  const { FRAGS, wasm, error } = await load(); if (error) throw Object.assign(new Error(error), { code: "missing_dependency" });
  const importer = new FRAGS.IfcImporter(); importer.wasm = { absolute: true, path: wasm };
  const out = await importer.process({ bytes: ifcBytes instanceof Uint8Array ? ifcBytes : new Uint8Array(ifcBytes), progressCallback: (p) => onProgress?.(p) });
  return Buffer.from(out);
}

/** Read a .frag back: item count by IFC class, items with geometry and their total volume (used by the tests and to check an export). */
export async function fragmentsSummary(fragBytes) {
  const { FRAGS, error } = await load(); if (error) throw Object.assign(new Error(error), { code: "missing_dependency" });
  const m = new FRAGS.SingleThreadedFragmentsModel("summary", new Uint8Array(fragBytes)); await m.ready;
  try { const byClass = m.getItemsOfCategories([/.*/]); const geo = m.getItemsIdsWithGeometry();
    return { classes: Object.fromEntries(Object.entries(byClass).map(([k, v]) => [k, v.length])), with_geometry: geo.length, volume_m3: Math.round(m.getItemsVolume(geo) * 1000) / 1000 }; }
  finally { m.dispose(); }
}


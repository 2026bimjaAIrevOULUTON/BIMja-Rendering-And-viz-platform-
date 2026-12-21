// A whole rendering studio project as one file: <name>.bimjaapp. It holds the studio's settings (materials and rules,
// views, walkthroughs, timeline, light, display, section, site) and the .bimja model files themselves, so the project
// opens on another PC or from another folder without the folders it was made from.
//
// The file is a ZIP archive without compression (the models are compressed already), with ZIP64 sizes, so 7-Zip or
// Windows can look inside it:
//   scene.json                the studio's settings (format bimja-studio-scene)
//   models/01-<name>.bimja    each model, byte for byte
//   media/<name>              rendered films and pictures, when asked for
//   manifest.json             what is inside, with sizes and SHA-256 checksums (written last)
//
// Saving streams file to file: no model is held in memory. It writes beside the target (<file>.saving-xxxx) and renames
// when everything is on disk, so a save that is interrupted leaves the earlier file as it was. Opening reads the models
// by range straight out of the package: nothing is unpacked. Everything stays on this PC. MIT licence, see LICENSE.
import { promises as fsp, existsSync, statSync, createReadStream, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join, dirname, basename, isAbsolute, resolve, extname, sep } from "node:path"; import { createHash, randomBytes } from "node:crypto"; import { homedir } from "node:os"; import { spawn } from "node:child_process"; import zlib from "node:zlib";

export const APP_FORMAT = "bimja-app-project", APP_VERSION = 1, APP_EXT = ".bimjaapp";
const fail = (message, code = "bad_arg", status = 400) => { throw Object.assign(new Error(message), { code, status }); };
const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf, crc = 0) => { if (zlib.crc32) return zlib.crc32(buf, crc); let c = ~crc >>> 0; for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }; /* Node 20 has no zlib.crc32 */
const safeName = (s) => String(s || "model").replace(/[^\w .()-]+/g, "-").replace(/^[^\w]+/, "").slice(0, 100) || "model";
const dosTime = (d = new Date()) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

/** The path of a project file as the person gave it: absolute, ending in .bimjaapp. */
export function checkPath(p) {
  const s = String(p || "").trim().replace(/^"(.*)"$/, "$1"); if (!s) fail("give the file's full path, for example D:\\Projects\\Site.bimjaapp"); if (s.includes("\0")) fail("that is not a file path");
  if (!isAbsolute(s)) fail(`give the full path of the file (with its drive and folders), not "${s}"`); if (extname(s).toLowerCase() !== APP_EXT) fail(`a project file ends in ${APP_EXT}`); return resolve(s);
}

function localHeader(name, size, t) { const n = Buffer.from(name, "utf8"), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(45, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8); h.writeUInt16LE(t.time, 10); h.writeUInt16LE(t.date, 12); h.writeUInt32LE(0, 14); h.writeUInt32LE(0xffffffff, 18); h.writeUInt32LE(0xffffffff, 22); h.writeUInt16LE(n.length, 26); h.writeUInt16LE(20, 28);
  const x = Buffer.alloc(4); x.writeUInt16LE(1, 0); x.writeUInt16LE(16, 2); return Buffer.concat([h, n, x, u64(size), u64(size)]); }
function centralHeader(e, t) { const n = Buffer.from(e.name, "utf8"), h = Buffer.alloc(46); h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(45, 4); h.writeUInt16LE(45, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(t.time, 12); h.writeUInt16LE(t.date, 14); h.writeUInt32LE(e.crc32, 16); h.writeUInt32LE(0xffffffff, 20); h.writeUInt32LE(0xffffffff, 24); h.writeUInt16LE(n.length, 28); h.writeUInt16LE(28, 30); h.writeUInt32LE(0xffffffff, 42);
  const x = Buffer.alloc(4); x.writeUInt16LE(1, 0); x.writeUInt16LE(24, 2); return Buffer.concat([h, n, x, u64(e.size), u64(e.size), u64(e.offset)]); }

/** Read the list of what is in a package: [{ name, size, crc32, offset (of its bytes) }]. Throws when the file is not a whole package. */
export async function readEntries(file) {
  const fh = await fsp.open(file, "r");
  try { const size = (await fh.stat()).size, head = Buffer.alloc(2); await fh.read(head, 0, 2, 0); const link = "this is the Navisworks add-in's project link (a small text file), not a whole project: open it from the Project button in Navisworks"; if (size < 22) fail(head[0] === 0x7b ? link : "the file is too short to be a project", "not_a_package"); const tailLen = Math.min(size, 66000), tail = Buffer.alloc(tailLen); await fh.read(tail, 0, tailLen, size - tailLen);
    let e = -1; for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; } if (e < 0) { fail(head.toString() === "PK" ? "the end of the file is missing (an interrupted copy or save): project.recover can save what is whole in it" : head[0] === 0x7b ? link : "not a BIMja project file", head.toString() === "PK" ? "truncated" : "not_a_package"); }
    let count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (e >= 20 && tail.readUInt32LE(e - 20) === 0x07064b50) { const zo = Number(tail.readBigUInt64LE(e - 20 + 8)), z = Buffer.alloc(56); await fh.read(z, 0, 56, zo); if (z.readUInt32LE(0) !== 0x06064b50) fail("the file's directory is damaged", "damaged"); count = Number(z.readBigUInt64LE(32)); cdSize = Number(z.readBigUInt64LE(40)); cdOff = Number(z.readBigUInt64LE(48)); }
    if (cdOff + cdSize > size || cdSize > 64 * 1024 * 1024) fail("the file's directory is damaged", "damaged"); const cd = Buffer.alloc(cdSize); await fh.read(cd, 0, cdSize, cdOff); const out = []; let p = 0;
    for (let i = 0; i < count; i++) { if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) fail("the file's directory is damaged", "damaged"); const method = cd.readUInt16LE(p + 10), n = cd.readUInt16LE(p + 28), x = cd.readUInt16LE(p + 30), c = cd.readUInt16LE(p + 32); let csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24), off = cd.readUInt32LE(p + 42); const name = cd.toString("utf8", p + 46, p + 46 + n);
      for (let q = p + 46 + n, end = q + x; q + 4 <= end; ) { const id = cd.readUInt16LE(q), len = cd.readUInt16LE(q + 2); if (id === 1) { let r = q + 4; if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(r)); r += 8; } if (csize === 0xffffffff) { csize = Number(cd.readBigUInt64LE(r)); r += 8; } if (off === 0xffffffff) off = Number(cd.readBigUInt64LE(r)); } q += 4 + len; }
      if (method !== 0 || csize !== usize) fail(`"${name}" is compressed: this is not a file the studio wrote`, "not_a_package"); const lh = Buffer.alloc(30); await fh.read(lh, 0, 30, off); if (lh.readUInt32LE(0) !== 0x04034b50) fail(`"${name}" is damaged`, "damaged"); const data = off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28); if (data + usize > size) fail(`"${name}" reaches past the end of the file`, "damaged");
      out.push({ name, size: usize, crc32: cd.readUInt32LE(p + 16), offset: data }); p += 46 + n + x + c; }
    return out;
  } finally { await fh.close(); }
}
async function readEntry(file, e, max = 64 * 1024 * 1024) { if (e.size > max) fail(`"${e.name}" is too large to read whole`); const fh = await fsp.open(file, "r"); try { const b = Buffer.alloc(e.size); await fh.read(b, 0, e.size, e.offset); return b; } finally { await fh.close(); } }
/** The manifest and the settings of a package. */
export async function readPackage(file) {
  const entries = await readEntries(file), by = new Map(entries.map((e) => [e.name, e])), m = by.get("manifest.json") || fail("the file has no manifest: not a BIMja project", "not_a_package"); let manifest; try { manifest = JSON.parse((await readEntry(file, m)).toString("utf8")); } catch { fail("the manifest cannot be read", "damaged"); }
  if (manifest.format !== APP_FORMAT) fail("not a BIMja project file", "not_a_package"); if (manifest.version > APP_VERSION) fail(`this project was saved by a newer BIMja (project format ${manifest.version}; this one reads ${APP_VERSION}): update BIMja to open it`, "newer");
  return { manifest, entries, by, bytes: statSync(file).size };
}
export async function readScene(file, pkg) { const e = pkg.by.get("scene.json") || fail("the project has no settings in it", "damaged"); const b = await readEntry(file, e); if (pkg.manifest.scene?.sha256 && createHash("sha256").update(b).digest("hex") !== pkg.manifest.scene.sha256) fail("the project's settings are damaged (checksum)", "damaged"); return JSON.parse(b.toString("utf8")); }

/**
 * Write a package. models: [{ name, batch, path } or { name, batch, from: { file, offset, size } }] (a model inside a package);
 * media: [{ name, path }]. Returns the manifest plus { file, bytes, seconds }.
 */
export async function writePackage(file, { name, scene, models = [], media = [], appVersion = "", overwrite = false, missing = [], onProgress = null } = {}) {
  file = checkPath(file); const t0 = Date.now(), t = dosTime(); let prev = null;
  if (existsSync(file)) { try { prev = (await readPackage(file)).manifest; } catch { if (!overwrite) fail(`${file} exists and is not a BIMja project: choose another name, or say overwrite`, "exists", 409); } }
  if (prev && !overwrite && scene?.project_id && prev.id !== scene.project_id) fail(`${file} is another project ("${prev.name}", revision ${prev.revision}): choose another name, or say overwrite`, "exists", 409);
  const same = prev && (!scene?.project_id || prev.id === scene.project_id), id = same ? prev.id : scene?.project_id || randomBytes(8).toString("hex"), revision = same ? (prev.revision || 0) + 1 : 1;
  mkdirSync(dirname(file), { recursive: true }); const tmp = `${file}.saving-${randomBytes(3).toString("hex")}`, fh = await fsp.open(tmp, "w"), dir = []; let pos = 0;
  const total = models.reduce((s, m) => s + (m.from ? m.from.size : statSync(m.path).size), 0) + media.reduce((s, m) => s + (m.from ? m.from.size : statSync(m.path).size), 0); let done = 0;
  const put = async (b) => { await fh.write(b, 0, b.length, pos); pos += b.length; };
  const addBuffer = async (entry, b) => { const h = localHeader(entry, b.length, t), crc = crc32(b); h.writeUInt32LE(crc, 14); const offset = pos; await put(h); await put(b); dir.push({ name: entry, size: b.length, crc32: crc, offset, data: offset + h.length }); return { bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") }; };
  const addFile = async (entry, src, start, size) => { const h = localHeader(entry, size, t), offset = pos, sha = createHash("sha256"); let crc = 0, n = 0; await put(h);
    if (size) for await (const chunk of createReadStream(src, { start, end: start + size - 1, highWaterMark: 4 * 1024 * 1024 })) { crc = crc32(chunk, crc); sha.update(chunk); await put(chunk); n += chunk.length; done += chunk.length; onProgress?.(done, total); }
    if (n !== size) fail(`${basename(src)} changed while it was being saved (${n} of ${size} bytes): save again`, "changed", 409); const c = Buffer.alloc(4); c.writeUInt32LE(crc >>> 0, 0); await fh.write(c, 0, 4, offset + 14); dir.push({ name: entry, size, crc32: crc >>> 0, offset, data: offset + h.length }); return { bytes: size, sha256: sha.digest("hex") }; };
  try {
    const sceneOut = { ...scene, project_id: id }, sc = await addBuffer("scene.json", Buffer.from(JSON.stringify(sceneOut), "utf8")), used = new Set(), inv = [], med = [];
    for (let i = 0; i < models.length; i++) { const m = models[i]; let base = safeName(m.name).replace(/\.bimja$/i, ""), entry = `models/${String(i + 1).padStart(2, "0")}-${base}.bimja`; while (used.has(entry.toLowerCase())) entry = entry.replace(/\.bimja$/, "_.bimja"); used.add(entry.toLowerCase());
      const r = m.from ? await addFile(entry, m.from.file, m.from.offset, m.from.size) : await addFile(entry, m.path, 0, statSync(m.path).size); inv.push({ name: m.name, entry, bytes: r.bytes, sha256: r.sha256, ...(m.batch ? { batch: m.batch } : {}) }); }
    for (const m of media) { let entry = `media/${safeName(m.name)}`; while (used.has(entry.toLowerCase())) entry = entry.replace(/(\.[^.]*)?$/, "_$1"); used.add(entry.toLowerCase()); const r = m.from ? await addFile(entry, m.from.file, m.from.offset, m.from.size) : await addFile(entry, m.path, 0, statSync(m.path).size); med.push({ name: m.name, entry, bytes: r.bytes, sha256: r.sha256 }); }
    const count = (x) => (Array.isArray(x) ? x.length : x && typeof x === "object" ? Object.keys(x).length : 0), mat = scene?.materials || {};
    const manifest = { format: APP_FORMAT, version: APP_VERSION, id, name: String(name || basename(file, extname(file))).slice(0, 120), revision, saved: new Date().toISOString(), app_version: appVersion, embedded: missing.length === 0,
      scene: { entry: "scene.json", ...sc, inventory: { views: count(scene?.views), walkthroughs: count(scene?.walks), timeline_clips: count(scene?.film?.clips), material_rules: count(mat.rules), material_edits: count(mat.edits), site: !!scene?.site, section: !!scene?.section } },
      models: inv, media: med, not_embedded: missing, totals: { models: inv.length, model_bytes: inv.reduce((s, m) => s + m.bytes, 0), media_bytes: med.reduce((s, m) => s + m.bytes, 0) } };
    await addBuffer("manifest.json", Buffer.from(JSON.stringify(manifest, null, 1), "utf8"));
    const cdOff = pos; for (const e of dir) await put(centralHeader(e, t)); const cdSize = pos - cdOff, z = Buffer.alloc(56); z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14); z.writeBigUInt64LE(BigInt(dir.length), 24); z.writeBigUInt64LE(BigInt(dir.length), 32); z.writeBigUInt64LE(BigInt(cdSize), 40); z.writeBigUInt64LE(BigInt(cdOff), 48);
    const loc = Buffer.alloc(20); loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(pos), 8); loc.writeUInt32LE(1, 16); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10); end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
    await put(z); await put(loc); await put(end); await fh.sync(); await fh.close(); for (let i = 0; ; i++) { try { await fsp.rename(tmp, file); break; } catch (e) { if (i >= 20 || !(e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES")) throw e; await new Promise((ok) => setTimeout(ok, 150)); } } /* Windows refuses the swap while the earlier file is being read: wait for the reads to end */ /* only now does the earlier file go: an interrupted save leaves it whole */
    return { ...manifest, file, bytes: pos, layout: dir.map((e) => ({ name: e.name, size: e.size, offset: e.data })), seconds: Number(((Date.now() - t0) / 1000).toFixed(2)) };
  } catch (e) { try { await fh.close(); } catch { /* closed */ } try { rmSync(tmp, { force: true }); } catch { /* left for the person to delete */ } throw e; }
}

/** Check a package: the directory, the manifest against it, and (deep) every checksum. */
export async function validatePackage(file, { deep = false } = {}) {
  file = checkPath(file); if (!existsSync(file)) fail(`no such file: ${file}`, "not_found", 404); const problems = [], warnings = []; let pkg;
  try { pkg = await readPackage(file); } catch (e) { return { ok: false, file, problems: [e.message], warnings, code: e.code || "damaged", checked: "directory" }; }
  const { manifest, by } = pkg; try { await readScene(file, pkg); } catch (e) { problems.push(e.message); }
  for (const m of [...(manifest.models || []), ...(manifest.media || [])]) { const e = by.get(m.entry); if (!e) { problems.push(`"${m.name}" is named in the manifest but is not in the file`); continue; } if (e.size !== m.bytes) { problems.push(`"${m.name}" has ${e.size} bytes, the manifest says ${m.bytes}`); continue; }
    if (deep) { const sha = createHash("sha256"); let crc = 0; if (e.size) for await (const c of createReadStream(file, { start: e.offset, end: e.offset + e.size - 1, highWaterMark: 4 * 1024 * 1024 })) { sha.update(c); crc = crc32(c, crc); } if (sha.digest("hex") !== m.sha256 || (crc >>> 0) !== e.crc32) problems.push(`"${m.name}" is damaged (checksum)`); } }
  if (manifest.not_embedded?.length) warnings.push(`${manifest.not_embedded.length} model${manifest.not_embedded.length === 1 ? " is" : "s are"} not inside the file: ${manifest.not_embedded.map((m) => m.name).join(", ")}`);
  for (const f of siblings(file)) warnings.push(`an interrupted save was left beside the file: ${basename(f)} (it can be deleted)`);
  return { ok: !problems.length, file, name: manifest.name, revision: manifest.revision, saved: manifest.saved, app_version: manifest.app_version, bytes: pkg.bytes, models: (manifest.models || []).length, problems, warnings, checked: deep ? "directory, sizes and every checksum" : "directory, sizes and the settings' checksum" };
}
const siblings = (file) => { try { return readdirSync(dirname(file)).filter((n) => n.startsWith(`${basename(file)}.saving-`)).map((n) => join(dirname(file), n)); } catch { return []; } };

/** Save what is whole in a file whose end is missing (an interrupted copy): a new package beside it. */
export async function recoverPackage(file, { appVersion = "" } = {}) {
  file = checkPath(file); if (!existsSync(file)) fail(`no such file: ${file}`, "not_found", 404); try { const v = await validatePackage(file, { deep: true }); if (v.ok) return { recovered: false, file, note: "the file is whole: nothing to recover", ...v }; } catch { /* read it piece by piece below */ }
  const fh = await fsp.open(file, "r"), size = (await fh.stat()).size, found = []; let p = 0;
  try { for (;;) { const h = Buffer.alloc(30); if (p + 30 > size) break; await fh.read(h, 0, 30, p); if (h.readUInt32LE(0) !== 0x04034b50) break; const n = h.readUInt16LE(26), x = h.readUInt16LE(28), rest = Buffer.alloc(n + x); await fh.read(rest, 0, n + x, p + 30); let len = h.readUInt32LE(22);
      for (let q = n; q + 4 <= n + x; ) { const id = rest.readUInt16LE(q), l = rest.readUInt16LE(q + 2); if (id === 1 && len === 0xffffffff) len = Number(rest.readBigUInt64LE(q + 4)); q += 4 + l; } const data = p + 30 + n + x; if (data + len > size) break; found.push({ name: rest.toString("utf8", 0, n), size: len, crc32: h.readUInt32LE(14), offset: data }); p = data + len; } } finally { await fh.close(); }
  const whole = []; for (const e of found) { let crc = 0; if (e.size) for await (const c of createReadStream(file, { start: e.offset, end: e.offset + e.size - 1, highWaterMark: 4 * 1024 * 1024 })) crc = crc32(c, crc); if ((crc >>> 0) === e.crc32) whole.push(e); }
  const sc = whole.find((e) => e.name === "scene.json"); if (!sc) fail("nothing whole could be read from the file: not even its settings", "damaged", 422); const scene = JSON.parse((await readEntry(file, sc)).toString("utf8")), models = whole.filter((e) => /^models\/.+\.bimja$/i.test(e.name)), names = (scene.files || []).map((f) => f.name);
  const list = models.map((e) => { const k = Number(/^models\/(\d+)-/.exec(e.name)?.[1]) - 1; return { name: names[k] || basename(e.name).replace(/^\d+-/, ""), from: { file, offset: e.offset, size: e.size } }; }), lost = names.filter((n) => !list.some((m) => m.name === n)).map((n) => ({ name: n, reason: "was not whole in the damaged file" }));
  const out = file.replace(/\.bimjaapp$/i, "") + ".recovered" + APP_EXT, r = await writePackage(out, { name: `${basename(file, extname(file))} (recovered)`, scene: { ...scene, project_id: undefined }, models: list, appVersion, overwrite: true, missing: lost });
  return { recovered: true, file: out, from: file, models: list.length, lost: lost.map((m) => m.name), bytes: r.bytes, note: lost.length ? `${lost.length} model${lost.length === 1 ? " was" : "s were"} not whole and must be added again` : "settings and every model were whole" };
}

const recentFile = () => process.env.BIMJA_RECENT_PROJECTS || join(homedir(), ".bimja-render", "recent-projects.json");
export function recentProjects() { try { return JSON.parse(readFileSync(recentFile(), "utf8")).filter((r) => r && typeof r.path === "string").map((r) => ({ ...r, exists: existsSync(r.path) })); } catch { return []; } }
function remember(r) { try { const f = recentFile(), list = [r, ...recentProjects().filter((x) => x.path.toLowerCase() !== r.path.toLowerCase())].slice(0, 12).map(({ exists, ...x }) => x); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(list, null, 1)); } catch { /* the list is a convenience */ } }

/** Windows' own file dialog, so the person picks the folder instead of typing a path. Resolves to a path, "" (cancelled) or null (no dialog on this system). */
export function pickFile(mode, suggested = "") {
  if (process.platform !== "win32") return Promise.resolve(null); const name = safeName(basename(String(suggested || "Project"), APP_EXT)), dlg = mode === "open" ? "OpenFileDialog" : "SaveFileDialog";
  const ps = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.${dlg}; $d.Filter = 'BIMja project (*.bimjaapp)|*.bimjaapp'; $d.Title = '${mode === "open" ? "Open a BIMja project" : "Save the BIMja project as"}'; ${mode === "open" ? "" : `$d.FileName = '${name}'; $d.DefaultExt = 'bimjaapp'; $d.OverwritePrompt = $false; `}$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }; $o.Show(); if ($d.ShowDialog($o) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write($d.FileName) }; $o.Close()`;
  return new Promise((ok) => { let out = ""; const c = spawn("powershell.exe", ["-NoProfile", "-STA", "-NonInteractive", "-Command", ps], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }); c.stdout.on("data", (d) => { out += d; }); c.on("error", () => ok(null)); c.on("close", () => ok(out.trim())); });
}

/**
 * Routes under /api/render-studio/app. modelFile(libraryId) gives a .bimja file's path on this PC; rendersRoot is where renders are kept.
 * POST save { path, name, scene, models: [{ name, batch, library } | { name, batch, package, index }], media: [rel], overwrite }
 * POST open { path } · POST inspect { path } · POST validate { path, deep } · POST recover { path } · POST pick { mode, suggested }
 * GET recent · GET pkg/<id>/<n> (a model of an opened package, by range)
 */
export function projectRoutes({ json, readBody, modelFile, rendersRoot, appVersion = "", overlays = null }) {
  const open = new Map(); /* packages opened in this run: id -> { file, models: [{ name, offset, size }] } */
  const body = async (req) => JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString("utf8") || "{}");
  const register = (file, pkg) => { const models = (pkg.manifest.models || []).map((m) => { const e = pkg.by.get(m.entry) || fail(`"${m.name}" is not in the file`, "damaged", 422); return { name: m.name, batch: m.batch, offset: e.offset, size: e.size }; }); const id = randomBytes(9).toString("base64url"); open.set(id, { file, models }); if (open.size > 12) open.delete(open.keys().next().value); return { id, models }; };
  return async function handle(req, res, p) {
    if (!p.startsWith("/api/render-studio/app/")) return false; const sub = p.slice("/api/render-studio/app".length);
    try {
      let m = sub.match(/^\/pkg\/([\w-]+)\/(\d+)$/);
      if (m && req.method === "GET") { const pk = open.get(m[1]), e = pk?.models[Number(m[2])]; if (!e || !existsSync(pk.file)) return json(res, 404, { error: "that project file is not open any more: open it again" }); const size = e.size, range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
        if (range) { const a = Number(range[1]), b = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1); if (a > b || a >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return true; } res.writeHead(206, { "Content-Type": "application/octet-stream", "Content-Length": b - a + 1, "Content-Range": `bytes ${a}-${b}/${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" }); createReadStream(pk.file, { start: e.offset + a, end: e.offset + b }).pipe(res); return true; }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" }); if (size) createReadStream(pk.file, { start: e.offset, end: e.offset + size - 1 }).pipe(res); else res.end(); return true; }
      if (sub === "/recent" && req.method === "GET") return json(res, 200, { projects: recentProjects() });
      if (req.method !== "POST") return json(res, 404, { error: "unknown project endpoint" }); const b = await body(req);
      if (sub === "/pick") { const f = await pickFile(b.mode === "open" ? "open" : "save", b.suggested); return json(res, 200, f === null ? { supported: false, note: "no file dialog on this system: type the file's full path" } : { supported: true, path: f }); }
      if (sub === "/save") { const file = checkPath(b.path); if (!b.scene || b.scene.format !== "bimja-studio-scene") fail("send the studio's settings (scene)"); const models = [], missing = [], placed = [];
        for (const x of b.models || []) { const name = String(x.name || "model"), n0 = models.length; if (x.library) { const f = modelFile(String(x.library)); if (f) models.push({ name, batch: x.batch, path: f }); else missing.push({ name, gone: true, reason: "its file is not on this PC any more" }); }
          else if (x.package) { const pk = open.get(String(x.package)), e = pk?.models[Number(x.index)]; if (e && existsSync(pk.file)) models.push({ name, batch: x.batch, from: { file: pk.file, offset: e.offset, size: e.size } }); else missing.push({ name, gone: true, reason: "the project file it came from is not open any more" }); }
          else missing.push({ name, reason: "it was opened by picking the file in the browser, which gives the app no path: open it from the Library (the Navisworks export folder) so it can be put in the project file" }); placed.push(models.length > n0 ? n0 : null); }
        /* pictures and films: a path under the renders folder, as a render receipt gives it (absolute) or relative to that folder; one that is not there is named in the answer */
        const media = [], mediaMissing = [], root = resolve(rendersRoot); for (const rel of (b.media || []).slice(0, 200)) { const f = isAbsolute(String(rel)) ? resolve(String(rel)) : resolve(root, String(rel)); if (f.startsWith(root + sep) && existsSync(f) && statSync(f).isFile()) media.push({ name: basename(f), path: f }); else mediaMissing.push(String(rel)); }
        /* reference pictures laid over the site go into the file too (media named overlay-<id>), so the project opens whole on another PC */
        const pics = overlays ? [...new Set((Array.isArray(b.scene.overlays) ? b.scene.overlays : []).map((o) => String(o?.image?.id || "")))].filter(Boolean) : [], picsMissing = [];
        for (const id of pics) { const f = overlays.file(id); if (f) media.push({ name: `overlay-${basename(f)}`, path: f }); else picsMissing.push(id); }
        let prevPkg = null; try { if (existsSync(file)) prevPkg = await readPackage(file); } catch { /* not a project: writePackage answers */ } const sameProject = prevPkg && (!b.scene.project_id || prevPkg.manifest.id === b.scene.project_id);
        if (sameProject && b.keep_media !== false) for (const m of [...(prevPkg.manifest.media || [])].reverse()) { const e = prevPkg.by.get(m.entry); if (e && !media.some((x) => x.name === m.name) && !(/^overlay-[a-f0-9]{24}\./.test(m.name) && !picsMissing.includes(m.name.slice(8, 32)))) media.unshift({ name: m.name, from: { file, offset: e.offset, size: e.size } }); } /* what the file holds already stays in it; a new file of the same name takes its place */
        if (b.embedded_only && missing.length) fail(`${missing.length} model${missing.length === 1 ? "" : "s"} cannot be put in the file: ${missing.map((x) => `${x.name} (${x.reason})`).join("; ")}`, "not_embedded", 409);
        if (!b.overwrite) { /* never a save that quietly loses a model: one whose file has gone, or one the file at that path holds now */
          const gone = missing.filter((x) => x.gone); if (gone.length) fail(`not saved: ${gone.map((x) => `${x.name} (${x.reason})`).join("; ")}. Open the model again, or take it out of the scene, then save.`, "model_missing", 409);
          const lost = sameProject ? (prevPkg.manifest.models || []).filter((m) => missing.some((x) => x.name === m.name)) : []; if (lost.length) fail(`not saved: ${file} holds ${lost.map((m) => m.name).join(", ")} now, and this save would leave ${lost.length === 1 ? "it" : "them"} out (opened by picking the file in the browser). Open ${lost.length === 1 ? "it" : "them"} from the Library, or say overwrite.`, "model_missing", 409); }
        for (const x of missing) delete x.gone;
        const r = await writePackage(file, { name: b.name, scene: b.scene, models, media, overwrite: !!b.overwrite, missing, appVersion });
        { const at = new Map(r.layout.map((e) => [e.name, e])), now = r.models.map((x) => ({ name: x.name, batch: x.batch, offset: at.get(x.entry).offset, size: x.bytes })); /* models being read from the earlier file of this path: they are at other places in the new one. Done before anything else is awaited, so no read falls between the two files. */
          for (const v of open.values()) if (v.file === file) v.models = v.models.map((old) => (old && now.find((n) => n.name === old.name && n.size === old.size)) || null); }
        const pkg = await readPackage(file), reg = register(file, pkg); remember({ path: file, name: r.name, revision: r.revision, saved: r.saved, bytes: r.bytes, models: r.totals.models });
        return json(res, 200, { saved: true, file, name: r.name, id: r.id, revision: r.revision, bytes: r.bytes, seconds: r.seconds, models: r.totals.models, media: r.media.length, media_not_found: mediaMissing, overlays: pics.length - picsMissing.length, overlays_not_found: picsMissing, not_embedded: missing, package: reg.id, placed }); } /* placed: for each model sent, its number in the new file (null: not in it) */
      if (sub === "/open") { const file = checkPath(b.path); if (!existsSync(file)) fail(`no such file: ${file}`, "not_found", 404); const pkg = await readPackage(file), scene = await readScene(file, pkg), reg = register(file, pkg); if (overlays) for (const m of pkg.manifest.media || []) { const id = /^overlay-([a-f0-9]{24})\./.exec(m.name)?.[1], e = id && pkg.by.get(m.entry); if (e && !overlays.file(id)) { try { overlays.add(await readEntry(file, e, 96 * 1024 * 1024)); } catch { /* a damaged picture: the studio says it is missing */ } } } /* the project's reference pictures, onto this PC */ remember({ path: file, name: pkg.manifest.name, revision: pkg.manifest.revision, saved: pkg.manifest.saved, bytes: pkg.bytes, models: reg.models.length });
        return json(res, 200, { file, bytes: pkg.bytes, manifest: pkg.manifest, scene, package: reg.id, models: reg.models.map((x, i) => ({ name: x.name, size: x.size, batch: x.batch, url: `/api/render-studio/app/pkg/${reg.id}/${i}`, index: i })) }); }
      if (sub === "/inspect") { const file = checkPath(b.path); if (!existsSync(file)) fail(`no such file: ${file}`, "not_found", 404); const pkg = await readPackage(file); return json(res, 200, { file, bytes: pkg.bytes, manifest: pkg.manifest, entries: pkg.entries.map((e) => ({ name: e.name, bytes: e.size })) }); }
      if (sub === "/validate") return json(res, 200, await validatePackage(b.path, { deep: !!b.deep }));
      if (sub === "/recover") return json(res, 200, await recoverPackage(b.path, { appVersion }));
      return json(res, 404, { error: "unknown project endpoint" });
    } catch (e) { return json(res, e.status || (e.code === "ENOENT" ? 404 : e.code === "EACCES" || e.code === "EPERM" ? 403 : 500), { error: e.code === "EACCES" || e.code === "EPERM" ? `Windows did not allow writing there (${e.path || ""}): choose a folder you may write to` : e.code === "ENOSPC" ? "the disk is full" : e.message, code: e.code || "error" }); }
  };
}

// Writes skills/catalog.json: every skill and setups pack the app and the plugin can update from this repository online
// (src/skills-online.js), with its size and SHA-256. Run after changing a skill or setups file, and raise its version here
// (or in the catalogue) so PCs that have the older one are offered the new one. `--check` only says whether the catalogue
// matches the files (the tests run it). MIT licence, see LICENSE.
import { readFileSync, writeFileSync, existsSync } from "node:fs"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url"; import { createHash } from "node:crypto";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), OUT = join(ROOT, "skills", "catalog.json");
const ITEMS = [
  { id: "bimja-design-manager", kind: "skill", path: "plugin/skills/bimja-design-manager/SKILL.md", title: "Design manager", summary: "Brief, audience, shot list from the setups, review gates and sign-off before a film or image set is rendered." },
  { id: "bimja-brief", kind: "skill", path: "plugin/skills/bimja-brief/SKILL.md", title: "Brief first", summary: "The few questions that matter, agreed requirements, a check against the model, then the output: renders, films, annotated views." },
  { id: "bimja-vdc", kind: "skill", path: "plugin/skills/bimja-vdc/SKILL.md", title: "VDC lead", summary: "Model readiness, federation, coordinates, recognition of data centre parts and looks applied as command files with receipts." },
  { id: "bimja-discipline-lead", kind: "skill", path: "plugin/skills/bimja-discipline-lead/SKILL.md", title: "Discipline lead", summary: "Checks each discipline (architecture, structure, cooling, white space, power, fire) is shown correctly before rendering." },
  { id: "bimja-engineering", kind: "skill", path: "plugin/skills/bimja-engineering/SKILL.md", title: "Engineering review", summary: "Technical correctness before issue: cooling path, aisle orientation, A/B power, redundancy, honest labels, no implied analysis." },
  { id: "setups-data-centre", kind: "setups", path: "skills/data-centre/setups.json", title: "Data centre setups", summary: "Overview, white space, hot and cold aisles, cooling and MEP, power chain, MEP coordination, section and a chaptered demonstration film." },
];
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { items: [] }; const problems = [];
const items = ITEMS.map((it) => { const buf = readFileSync(join(ROOT, it.path)); const sha256 = createHash("sha256").update(buf).digest("hex"); const was = old.items.find((x) => x.id === it.id);
  let version = was?.version || "1.0.0"; if (it.kind === "setups") version = JSON.parse(buf.toString("utf8")).pack_version;
  if (was && was.sha256 !== sha256 && was.version === version) problems.push(`${it.id} changed: raise its version (catalogue ${was.version}${it.kind === "setups" ? ", pack_version in the file" : ""})`);
  return { id: it.id, kind: it.kind, title: it.title, version, path: it.path, bytes: buf.length, sha256, summary: it.summary }; });
const cat = { format: "bimja-skills-catalog", version: 1, repository: "https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-", items };
const text = `${JSON.stringify(cat, null, 2)}\n`, same = existsSync(OUT) && readFileSync(OUT, "utf8") === text;
if (process.argv.includes("--check")) { if (!same) { console.error("skills/catalog.json does not match the files: run node scripts/skills-catalog.mjs"); process.exit(1); } console.log("skills catalogue OK"); process.exit(0); }
if (process.argv.includes("--bump")) { for (const it of items) { const was = old.items.find((x) => x.id === it.id); if (was && was.sha256 !== it.sha256 && was.version === it.version && it.kind === "skill") { const v = it.version.split(".").map(Number); v[2]++; it.version = v.join("."); } } problems.length = 0; }
if (problems.length) { console.error(problems.join("\n")); console.error("(or run with --bump to raise the patch version of changed skills)"); process.exit(1); }
writeFileSync(OUT, `${JSON.stringify(cat, null, 2)}\n`); console.log(`skills/catalog.json: ${items.map((i) => `${i.id} ${i.version}`).join(", ")}`);

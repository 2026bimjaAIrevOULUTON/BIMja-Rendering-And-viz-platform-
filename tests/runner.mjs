// Job runner: relative output folders still give the worker absolute paths (it runs inside the job folder).
import assert from "node:assert/strict"; import { writeFileSync, chmodSync, rmSync, readFileSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { startJob, waitJob } from "../src/blender.js";
if (process.platform === "win32") { console.log("runner: skipped on Windows"); process.exit(0); }
const stub = join(tmpdir(), `fake-python-${process.pid}.sh`); // stands in for python: checks the config path and its contents
writeFileSync(stub, `#!/bin/sh\ntest -f "$2" || { echo "config not found: $2" >&2; exit 3; }\ngrep -q '"scene": "/' "$2" && grep -q '"out_dir": "/' "$2" || { echo "relative paths in config" >&2; exit 4; }\n`); chmodSync(stub, 0o755);
const rel = `tmp-runner-test-${process.pid}`;
const r = startJob(JSON.parse(readFileSync("examples/pavilion.stills.json", "utf8")), { outRoot: rel, python: stub });
const f = await waitJob(r.id, 100); rmSync(rel, { recursive: true, force: true }); rmSync(stub);
assert.equal(f.status, "done", `${f.error}\n${f.log_tail}`); assert.ok(f.dir.startsWith("/"), "job folder is absolute");
console.log("runner OK: relative --out works, worker gets absolute config, scene and frame paths");

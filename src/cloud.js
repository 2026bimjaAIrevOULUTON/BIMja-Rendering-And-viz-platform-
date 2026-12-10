// Cloud Blender: the same job on a GitHub-hosted runner (.github/workflows/cloud-render.yml). The scene must be a URL
// the runner can download (a release asset, raw file in a repo, any https link). Results come back as a workflow artifact.
import { spawnSync } from "node:child_process"; import { checkJob } from "./job.js";
const gh = (args, input) => spawnSync("gh", args, { encoding: "utf8", input });

export function cloudStart(job, { repo } = {}) {
  checkJob(structuredClone(job)); if (!/^https?:\/\//.test(job.scene)) throw Object.assign(new Error("cloud renders need scene as an https URL the runner can download"), { code: "bad_arg" });
  const payload = Buffer.from(JSON.stringify(job)).toString("base64"); if (payload.length > 60000) throw Object.assign(new Error("job too large for a workflow input: move dressing into the scene file"), { code: "bad_arg" });
  const r = gh(["workflow", "run", "cloud-render.yml", ...(repo ? ["-R", repo] : []), "-f", `job_b64=${payload}`, "-f", `name=${(job.name || "job").replace(/[^\w-]+/g, "-")}`]);
  if (r.status !== 0) throw new Error(`gh workflow run failed: ${(r.stderr || r.stdout).trim()}`);
  const l = gh(["run", "list", "--workflow", "cloud-render.yml", "-L", "1", "--json", "databaseId,status,url", ...(repo ? ["-R", repo] : [])]);
  const run = JSON.parse(l.stdout || "[]")[0] || null; return { started: true, run, download: run ? `gh run download ${run.databaseId}${repo ? ` -R ${repo}` : ""}` : null };
}
export function cloudStatus(runId, { repo } = {}) {
  const r = gh(["run", "view", String(runId), "--json", "status,conclusion,url,createdAt,updatedAt", ...(repo ? ["-R", repo] : [])]); if (r.status !== 0) throw new Error((r.stderr || "").trim());
  return JSON.parse(r.stdout);
}

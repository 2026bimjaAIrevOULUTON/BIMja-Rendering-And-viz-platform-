// Talks to the BIMja Render agent on this PC (Blender). The studio served by the agent connects by itself
// (token in the link); the hosted studio connects when you paste the agent URL and token.
export class Agent {
  constructor(base, token) { this.base = base.replace(/\/$/, ""); this.token = token; }
  async call(path, body) { const r = await fetch(`${this.base}/api${path}`, { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` })); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; }
  health() { return fetch(`${this.base}/api/health`).then((r) => r.json()); }
  engines() { return this.call("/engines"); }
  hardware() { return this.call("/hardware"); } // CPU, memory, GPUs and running jobs of the PC
  uploadScene(text) { return this.call("/scenes", text); }
  start(job) { return this.call("/jobs", job); }
  job(id) { return this.call(`/jobs/${id}`); }
  cancel(id) { return this.call(`/jobs/${id}/cancel`, {}); }
  fileUrl(id, rel) { return `${this.base}/api/files/${id}/${rel.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(this.token)}`; }
}

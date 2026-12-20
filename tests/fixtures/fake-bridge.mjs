// A stand-in for the Navisworks add-in's local API on 127.0.0.1, with the export transport of navisworks/src/Core/ExportJobs.cs
// (request ids, one export at a time, status, cancel) and knobs to misbehave: a slow export, a connection dropped after the
// request arrived, a slow or busy health, an older add-in without /api/export/status. Used by tests/navisworks-transport.mjs.
import http from "node:http";

export async function fakeBridge(o = {}) {
  const b = { token: "transport-token", documentId: "doc000000001", exportMs: 0, dropExport: false, healthMs: 0, oldAddIn: false, ...o,
    posts: [], calls: [], jobs: new Map(), running: null };
  const finish = (job, state, extra = {}) => { Object.assign(job, { state, finished: new Date().toISOString(), ...extra }); if (b.running === job) b.running = null; };
  const startExport = (body) => {
    const job = { request_id: body.request_id, state: "running", started: new Date().toISOString(), cancel: false };
    b.jobs.set(job.request_id, job); b.running = job;
    const result = { dir: body.out_dir || body.dir || null, items: 7, triangles: 99 };
    return new Promise((done) => { const t0 = Date.now();
      const tick = () => { if (job.cancel) { finish(job, "cancelled", { error: `export cancelled (request_id ${job.request_id})` }); return done(job); }
        if (Date.now() - t0 >= b.exportMs) { finish(job, "done", { result }); return done(job); } setTimeout(tick, 10); };
      tick(); });
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1"); b.calls.push(`${req.method} ${url.pathname}`);
    const send = (code, body) => { if (!res.destroyed) { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); } };
    if (url.pathname === "/api/ping") return send(200, { ok: true, name: "bimja-navisworks-bridge" });
    if (req.headers.authorization !== `Bearer ${b.token}`) return send(401, { error: "token required" });
    let raw = ""; for await (const ch of req) raw += ch; const body = raw ? JSON.parse(raw) : {};
    const key = `${req.method} ${url.pathname}`;
    if (key === "GET /api/health") {
      if (b.healthMs) await new Promise((ok) => setTimeout(ok, b.healthMs));
      return send(200, { ok: true, name: "bimja-navisworks-bridge", navisworks: "2026", document: "invented.nwd", selected: 3, ...(b.oldAddIn ? {} : { document_id: b.documentId, busy: !!b.running, export_running: b.running?.request_id ?? null }) });
    }
    if (key === "GET /api/export/status" && !b.oldAddIn) {
      const id = url.searchParams.get("request_id"); const j = id ? b.jobs.get(id) : b.running;
      if (!j) return send(404, { error: `no export with request_id ${id}` });
      const { cancel, ...pub } = j; return send(200, pub);
    }
    if (key === "POST /api/export/cancel" && !b.oldAddIn) {
      const j = b.jobs.get(body.request_id); if (!j) return send(404, { error: "no export" });
      const asked = j.state === "running"; if (asked) j.cancel = true; return send(200, { request_id: j.request_id, state: j.state, cancel_requested: asked });
    }
    if (key === "POST /api/export") {
      b.posts.push(body);
      if (body.request_id && b.jobs.has(body.request_id) && !b.oldAddIn) { const { cancel, ...pub } = b.jobs.get(body.request_id); return send(200, { ...pub, repeated: true }); }
      if (b.running) return send(409, { error: `an export is already running (request_id ${b.running.request_id}); wait for it, or cancel it, and try again` });
      if (body.expect_document && body.expect_document !== b.documentId) return send(409, { error: "the document open in Navisworks is not the one this export was meant for (expect_document differs)" });
      if (!body.request_id) body.request_id = `auto-${b.posts.length}`;
      const p = startExport(body);
      if (b.dropExport) { req.socket.destroy(); return; } // the request arrived and the export runs, but the reply is lost
      const job = await p; return job.state === "done" ? send(200, { ...job.result, request_id: job.request_id, state: "done" }) : send(409, { error: job.error });
    }
    if (key === "GET /api/fail") return send(Number(url.searchParams.get("code")), { error: `failed with ${url.searchParams.get("code")}` });
    if (key === "GET /api/slow") { await new Promise((ok) => setTimeout(ok, 2000)); return send(200, { ok: true }); }
    send(404, { error: `no such endpoint: ${key}` });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  b.url = `http://127.0.0.1:${server.address().port}/`;
  b.env = { BIMJA_NAVISWORKS_URL: b.url, BIMJA_NAVISWORKS_TOKEN: b.token };
  b.close = () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  return b;
}

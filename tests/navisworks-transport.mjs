// Issue #12, transport between BIMja Render and the Navisworks add-in: error codes a caller can act on, a stale bridge file
// after a crash, a heartbeat that tells "busy" from "gone", and exports that are never sent twice: a timeout or a dropped
// connection is followed by status checks on the request id, not a second POST. Runs against tests/fixtures/fake-bridge.mjs.
import assert from "node:assert/strict"; import { writeFileSync, mkdtempSync, rmSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { bridgeInfo, bridgeCall, bridgeExport, navisworksStatus, exportStatus, cancelExport } from "../src/navisworks.js";
import { TOOLS } from "../src/mcp.js";
import { fakeBridge } from "./fixtures/fake-bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "bimja-transport-"));
const code = async (p, c, what) => { try { await p; assert.fail(`${what}: expected ${c}`); } catch (e) { assert.equal(e.code, c, `${what}: ${e.message}`); return e; } };
let checks = 0; const ok = () => checks++;

// 1. Finding the bridge: a file from a crashed Navisworks is stale, not "keep waiting"
const file = join(dir, "bridge.json"); writeFileSync(file, JSON.stringify({ url: "http://127.0.0.1:7790/", token: "t", pid: 4242 }));
assert.equal(bridgeInfo({ BIMJA_NAVISWORKS_BRIDGE_FILE: file }, { alive: (pid) => pid === 4242 }).pid, 4242); ok();
assert.throws(() => bridgeInfo({ BIMJA_NAVISWORKS_BRIDGE_FILE: file }, { alive: () => false }), (e) => e.code === "stale_bridge" && !e.retryable && /process 4242 has ended/.test(e.message)); ok();
writeFileSync(file, "{broken"); assert.throws(() => bridgeInfo({ BIMJA_NAVISWORKS_BRIDGE_FILE: file }), (e) => e.code === "stale_bridge"); ok();
await code(bridgeCall("/api/health", { env: { BIMJA_NAVISWORKS_BRIDGE_FILE: join(dir, "missing.json") } }), "not_connected", "no bridge file"); ok();
const st0 = await navisworksStatus({ env: { BIMJA_NAVISWORKS_BRIDGE_FILE: file } }); assert.ok(!st0.connected && st0.code === "stale_bridge", JSON.stringify(st0)); ok();

// 2. Every failure has a code and says whether trying again can help
const b = await fakeBridge(); const env = b.env;
const closed = await fakeBridge(); const closedEnv = closed.env; await closed.close();
let e = await code(bridgeCall("/api/health", { env: closedEnv }), "not_connected", "nothing listening"); assert.equal(e.retryable, true); ok();
e = await code(bridgeCall("/api/slow", { env, timeoutMs: 150 }), "timeout", "slow answer"); assert.ok(e.retryable && /may still be working/.test(e.message)); ok();
for (const [status, c, retry] of [[400, "bad_arg", false], [401, "unauthorized", false], [409, "conflict", false], [500, "bridge_error", false], [503, "bridge_error", true]]) {
  e = await code(bridgeCall(`/api/fail?code=${status}`, { env }), c, `HTTP ${status}`); assert.equal(e.status, status); assert.equal(e.retryable, retry, `HTTP ${status} retryable`); ok(); }
await code(bridgeCall("/api/health", { env: { ...env, BIMJA_NAVISWORKS_TOKEN: "wrong" } }), "unauthorized", "wrong token"); ok();

// 3. Heartbeat: answers in seconds; busy when health waits on Navisworks' main thread but ping answers; gone when nothing does
let st = await navisworksStatus({ env }); assert.ok(st.connected && !st.busy && st.document_id === b.documentId && Number.isFinite(st.answered_ms), JSON.stringify(st)); ok();
b.healthMs = 1500; st = await navisworksStatus({ env, timeoutMs: 200 }); assert.ok(st.connected && st.busy && st.code === "busy", JSON.stringify(st)); b.healthMs = 0; ok();
st = await navisworksStatus({ env: closedEnv }); assert.ok(!st.connected && st.code === "not_connected" && st.retryable, JSON.stringify(st)); ok();

// 4. A normal export: one POST, with a request id and the open document's id
let r = await bridgeExport({ out_dir: "/x" }, { env }); assert.equal(b.posts.length, 1); assert.ok(r.request_id && r.request_id === b.posts[0].request_id && r.items === 7 && r.state === "done"); assert.equal(b.posts[0].expect_document, b.documentId); ok();

// 5. The reply times out while Navisworks is still exporting: status checks, then the result; never a second POST
b.posts.length = 0; b.calls.length = 0; b.exportMs = 700;
r = await bridgeExport({ out_dir: "/x" }, { env, timeoutMs: 150, pollMs: 50 });
assert.equal(b.posts.length, 1, "one export only"); assert.ok(r.reconciled && r.items === 7 && r.status_checks >= 2, JSON.stringify(r)); ok();
assert.ok(b.calls.indexOf("GET /api/export/status") > b.calls.indexOf("POST /api/export"), "status checked after the timeout"); ok();

// 6. The connection drops after the request arrived: same, reconcile by request id
b.posts.length = 0; b.dropExport = true; b.exportMs = 200;
r = await bridgeExport({ out_dir: "/x" }, { env, pollMs: 40 }); assert.equal(b.posts.length, 1); assert.ok(r.reconciled && r.state === "done", JSON.stringify(r)); b.dropExport = false; ok();

// 7. Another export is running: refused before anything is sent (health names it); a 409 from the POST is not retried
b.posts.length = 0; b.exportMs = 600; const first = bridgeExport({ out_dir: "/x", request_id: "first-1" }, { env });
await new Promise((t) => setTimeout(t, 60));
e = await code(bridgeExport({ out_dir: "/x" }, { env }), "conflict", "export while one runs"); assert.equal(e.running, "first-1"); assert.equal(b.posts.length, 1); ok();
e = await code(bridgeExport({ out_dir: "/x", expect_document: null }, { env }), "conflict", "POST while one runs"); assert.equal(b.posts.length, 2, "the 409 is not retried"); ok();
// the caller retries the same request id (its own retry after a crash): the running job comes back, no second export
r = await bridgeExport({ out_dir: "/x", request_id: "first-1" }, { env: { ...env }, pollMs: 40 }).catch((x) => x);
assert.ok(r.code === "conflict" || r.state === "done", JSON.stringify(r)); ok(); // health sees it running first: conflict is the safe answer
r = await bridgeExport({ out_dir: "/x", request_id: "first-1", expect_document: null }, { env, pollMs: 40 }); assert.ok(r.state === "done" && r.reconciled, JSON.stringify(r)); ok();
assert.equal((await first).request_id, "first-1"); assert.equal(b.posts.filter((p) => p.request_id === "first-1").length, 2); assert.equal([...b.jobs.values()].filter((j) => j.request_id === "first-1").length, 1, "one job for the request id"); ok();

// 8. A different document is open by the time the export arrives: 409, not exported
b.posts.length = 0; b.exportMs = 0;
await code(bridgeExport({ out_dir: "/x", expect_document: "doc999999999" }, { env }), "conflict", "document changed"); assert.equal(b.jobs.size, 4, "no job was started"); ok();

// 9. Cancel: from another caller while the first waits on its status checks
b.exportMs = 2000; b.posts.length = 0;
const waiting = bridgeExport({ out_dir: "/x", request_id: "cancel-me" }, { env, timeoutMs: 100, pollMs: 40 });
await new Promise((t) => setTimeout(t, 150));
assert.equal((await exportStatus({}, { env })).request_id, "cancel-me", "status without an id gives the running export"); ok();
const c = await cancelExport({ request_id: "cancel-me" }, { env }); assert.equal(c.cancel_requested, true); ok();
e = await code(waiting, "cancelled", "cancelled export"); assert.equal(e.request_id, "cancel-me"); assert.equal(b.posts.length, 1); ok();
assert.throws(() => cancelExport({}, { env }), /request_id is required/); ok();
await code(exportStatus({ request_id: "never-sent" }, { env }), "bridge_error", "unknown request id (404)"); ok();

// 10. Navisworks restarted (or an older add-in with no status endpoint) while the reply was lost: say so, do not export again
b.exportMs = 500; b.oldAddIn = true; b.posts.length = 0;
e = await code(bridgeExport({ out_dir: "/x" }, { env, timeoutMs: 100, pollMs: 40 }), "export_unknown", "no record of the request"); assert.equal(b.posts.length, 1); assert.ok(/before exporting again/.test(e.message)); ok();
await new Promise((t) => setTimeout(t, 500)); b.oldAddIn = false;

// 11. Navisworks goes away during the status checks
b.exportMs = 5000; b.posts.length = 0;
const lost = bridgeExport({ out_dir: "/x" }, { env, timeoutMs: 100, pollMs: 40 });
await new Promise((t) => setTimeout(t, 200)); await b.close();
e = await code(lost, "not_connected", "Navisworks closed mid-export"); assert.ok(/went away/.test(e.message) && e.request_id); ok();

// 12. MCP: the new tools, and error codes in tool results
const names = TOOLS.map((t) => t.name); for (const n of ["navisworks_status", "navisworks_export_status", "navisworks_cancel_export"]) assert.ok(names.includes(n), n); ok();
assert.deepEqual(TOOLS.find((t) => t.name === "navisworks_cancel_export").inputSchema.required, ["request_id"]); ok();

rmSync(dir, { recursive: true, force: true });
console.log(`navisworks-transport OK: ${checks} checks (error codes, stale bridge, busy heartbeat, one export per request id, reconcile after timeout and drop, conflict, document check, cancel, restart)`);

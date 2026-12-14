// The agent's discovery file (for the Navisworks "Launch studio" button) and the Host-header guard. Imported by tests/agent.mjs.
import assert from "node:assert/strict"; import http from "node:http"; import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { agentFilePath, writeAgentFile, readAgentFile, removeAgentFile, processAlive } from "../src/agent-file.js"; import { createAgent } from "../src/agent.js";

const dir = join(tmpdir(), `bimja-agent-file-${process.pid}`); mkdirSync(dir, { recursive: true }); const f = join(dir, "render-agent.json");
assert.equal(agentFilePath({ BIMJA_RENDER_AGENT_FILE: f }), f);
assert.equal(agentFilePath({ LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local" }).replace(/\\/g, "/").endsWith("BIMja/render-agent.json"), true);
assert.equal(readAgentFile(f), null, "no file, no agent");
writeAgentFile({ url: "http://127.0.0.1:7788/", token: "tok", version: "9.9.9" }, f);
assert.deepEqual((({ url, token, pid, version }) => ({ url, token, pid, version }))(readAgentFile(f)), { url: "http://127.0.0.1:7788/", token: "tok", pid: process.pid, version: "9.9.9" });
assert.equal(processAlive(process.pid), true); assert.equal(processAlive(0), false);
const j = JSON.parse(readFileSync(f, "utf8")); writeFileSync(f, JSON.stringify({ ...j, pid: 2 ** 31 - 2 })); assert.equal(readAgentFile(f), null, "a file left by an agent that has ended is ignored");
writeFileSync(f, JSON.stringify({ ...j, url: "http://192.168.1.4:7788/" })); assert.equal(readAgentFile(f), null, "only this PC");
writeFileSync(f, "{not json"); assert.equal(readAgentFile(f), null);
writeFileSync(f, JSON.stringify({ ...j, pid: 12345678 })); removeAgentFile(f); assert.ok(existsSync(f), "another agent's file is left alone");
writeFileSync(f, JSON.stringify(j)); removeAgentFile(f); assert.ok(!existsSync(f), "its own file is removed");

// Host header guard (a page on another site cannot reach the API through DNS rebinding)
const a = createAgent({ port: 0, token: "host-guard-token-0001", outRoot: join(dir, "out") }); const base = new URL((await a.listen()).split("#")[0]);
const get = (host) => new Promise((ok, no) => http.get({ host: "127.0.0.1", port: base.port, path: "/api/health", headers: { Host: host } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", no));
assert.equal(await get(`127.0.0.1:${base.port}`), 200); assert.equal(await get(`localhost:${base.port}`), 200);
assert.equal(await get("evil.example"), 421); assert.equal(await get(`attacker.example:${base.port}`), 421);
a.server.close(); rmSync(dir, { recursive: true, force: true });
console.log("agent file OK: written, read, stale or remote ignored, removed only by its owner; Host header guard");

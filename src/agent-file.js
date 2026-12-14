// Where a running `bimja-render serve` says it listens, so the Navisworks add-in's "Launch studio" button (and any
// local tool) can reuse it instead of starting a second one: %LOCALAPPDATA%\BIMja\render-agent.json on Windows,
// ~/.local/share/BIMja/render-agent.json elsewhere, or BIMJA_RENDER_AGENT_FILE. {url, token, pid, version, started}.
// The folder is private to this user, like the Navisworks bridge file next to it. Removed when the agent stops,
// and ignored by readers when the process that wrote it is gone. MIT licence, see LICENSE.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"; import { dirname, join } from "node:path"; import { homedir } from "node:os";

export function agentFilePath(env = process.env) {
  if (env.BIMJA_RENDER_AGENT_FILE) return env.BIMJA_RENDER_AGENT_FILE;
  const base = env.LOCALAPPDATA || (process.platform === "win32" ? join(homedir(), "AppData", "Local") : join(homedir(), ".local", "share"));
  return join(base, "BIMja", "render-agent.json");
}

/** True when a process with this id is running (signal 0 only checks). */
export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

export function writeAgentFile({ url, token, version }, file = agentFilePath()) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ url, token, pid: process.pid, version, started: new Date().toISOString(),
    note: "Written by `bimja-render serve`. The Navisworks add-in reads it to open the studio. Keep the token private." }, null, 2), { mode: 0o600 });
  return file;
}

/** The running agent, or null when there is none (no file, unreadable, or its process has ended). */
export function readAgentFile(file = agentFilePath()) {
  if (!existsSync(file)) return null;
  let j; try { j = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  if (!j.url || !j.token) return null;
  const u = new URL(j.url); if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return null;
  return processAlive(j.pid) ? j : null;
}

/** Delete the file only if it still names this process (a newer agent may have replaced it). */
export function removeAgentFile(file = agentFilePath(), pid = process.pid) {
  try { if (JSON.parse(readFileSync(file, "utf8")).pid === pid) rmSync(file, { force: true }); } catch { /* already gone */ }
}

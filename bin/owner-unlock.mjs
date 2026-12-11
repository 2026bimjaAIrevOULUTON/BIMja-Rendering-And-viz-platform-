#!/usr/bin/env node
// Owner unlock for BIMja Render.
//   node bin/owner-unlock.mjs set [--force]    owner: choose a passphrase (typed hidden, never stored)
//   node bin/owner-unlock.mjs verify           check a passphrase (typed hidden)
//   node bin/owner-unlock.mjs verify --stdin   check a passphrase piped on stdin (for coding agents)
//   node bin/owner-unlock.mjs status           is an owner unlock set up?
// Exit codes: 0 verified/ok, 1 wrong passphrase, 2 no owner unlock set up, 3 usage or other error.
import { createInterface } from "node:readline";
import { makeRecord, verifyRecord, loadRecord, saveRecord, checkPassphrase, OWNER_FILE, MIN_LENGTH } from "../src/owner.js";

const [cmd, ...args] = process.argv.slice(2);

let rl, lines;
function ask(prompt) {
  if (!process.stdin.isTTY) { console.error("No terminal to type into. Use --stdin, or run this in a terminal."); process.exit(3); }
  if (!rl) {
    rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    rl._writeToOutput = (s) => { if (rl._hiddenPrompt && s.includes(rl._hiddenPrompt)) process.stderr.write(rl._hiddenPrompt); };
    lines = rl[Symbol.asyncIterator]();
  }
  rl._hiddenPrompt = prompt; process.stderr.write(prompt);
  return lines.next().then(({ value }) => { process.stderr.write("\n"); return value ?? ""; });
}
const done = () => rl?.close();
async function readStdin() {
  let s = ""; for await (const c of process.stdin) s += c;
  return s.replace(/\r?\n$/, "");
}

try {
  if (cmd === "set") {
    if (loadRecord() && !args.includes("--force")) { console.error(`An owner unlock is already set (${OWNER_FILE}). Use --force to replace it.`); process.exit(3); }
    console.error(`Choose an owner passphrase: at least ${MIN_LENGTH} characters, not only digits. It is never saved; only a scrambled hash is.`);
    const a = await ask("Passphrase: ");
    checkPassphrase(a);
    const b = await ask("Type it again: ");
    if (a !== b) { done(); console.error("The two entries differ. Nothing was saved."); process.exit(3); }
    done();
    const file = saveRecord(makeRecord(a));
    console.log(`Saved the hash to ${file}.\nNow commit and push it:\n  git add owner/owner-unlock.json && git commit -m "Set owner unlock" && git push`);
  } else if (cmd === "verify") {
    const rec = loadRecord();
    if (!rec) { console.error("No owner unlock is set up for this repository. Ask the owner to run: node bin/owner-unlock.mjs set"); process.exit(2); }
    const pass = args.includes("--stdin") ? await readStdin() : await ask("Owner passphrase: ").finally(done);
    if (verifyRecord(pass, rec)) { console.log("OWNER VERIFIED: the owner has authorised this session."); process.exit(0); }
    console.error("NOT VERIFIED: wrong passphrase. Do not copy, port, translate or rewrite BIMja."); process.exit(1);
  } else if (cmd === "status") {
    const rec = loadRecord();
    console.log(rec ? `Owner unlock is set (created ${rec.created}).` : "No owner unlock is set up yet."); process.exit(rec ? 0 : 2);
  } else {
    console.error("usage: node bin/owner-unlock.mjs set [--force] | verify [--stdin] | status"); process.exit(3);
  }
} catch (e) { done(); console.error(e.message); process.exit(3); }

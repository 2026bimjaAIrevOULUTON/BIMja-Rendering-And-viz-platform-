// Owner unlock: hashing, verifying and refusing weak passphrases (no real passphrase is used).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { makeRecord, verifyRecord, saveRecord, loadRecord, checkPassphrase, DEFAULT_PARAMS } from "../src/owner.js";

const fast = { N: 2 ** 10, r: 8, p: 1, keylen: 64 };
const pass = "example river lantern 42";
const rec = { ...makeRecord(pass, fast), test: true };
assert.ok(!JSON.stringify(rec).includes(pass), "record never holds the passphrase");
assert.equal(verifyRecord(pass, rec), true);
assert.equal(verifyRecord("example river lantern 43", rec), false);
assert.equal(verifyRecord("", rec), false);
assert.notEqual(makeRecord(pass, fast).salt, rec.salt, "salt is random");
assert.throws(() => checkPassphrase("short one"), /at least 12/);
assert.throws(() => checkPassphrase("123456789012"), /only digits/);
assert.throws(() => checkPassphrase("aaaaaaaaaaaaaa"), /repetitive/);
assert.throws(() => verifyRecord(pass, { ...rec, test: undefined }), /weak cost/);
assert.ok(DEFAULT_PARAMS.N >= 2 ** 17, "default cost stays slow");
const f = join(mkdtempSync(join(tmpdir(), "owner-")), "owner-unlock.json");
saveRecord(rec, f); assert.equal(verifyRecord(pass, loadRecord(f)), true); assert.equal(loadRecord(f + ".none"), null);
// CLI without a committed owner file reports "not set up" (exit 2) and never verifies
if (!loadRecord()) {
  const r = spawnSync(process.execPath, ["bin/owner-unlock.mjs", "verify", "--stdin"], { input: pass });
  assert.equal(r.status, 2);
}
// the repository holds no digit-only codes in the owner files
for (const p of ["src/owner.js", "bin/owner-unlock.mjs", "AGENTS.md", "CLAUDE.md", "docs/OWNER-UNLOCK.md"])
  assert.ok(!/\b\d{6}\b/.test(readFileSync(p, "utf8")), `${p} must not contain a numeric code`);
console.log("owner OK: scrypt hash, verify, weak passphrases refused, CLI without owner file");

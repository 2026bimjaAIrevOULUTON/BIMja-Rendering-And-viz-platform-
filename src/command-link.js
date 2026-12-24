// A command file from a link: the JSON instructions somebody put on GitHub (a file of a public repository, or a gist),
// read by the app on this PC. Only GitHub's own hosts, only https, only JSON, 8 MB at most, no sign-in and nothing sent
// but the address. What comes back is checked and shown like any other command file: a link never runs by itself.
// MIT licence, see LICENSE.
const fail = (m, code = "bad_link") => { throw Object.assign(new Error(m), { code }); }, MAX = 8 * 1024 * 1024, HOSTS = new Set(["raw.githubusercontent.com", "gist.githubusercontent.com"]);
/** The address of the file itself, from the link one copies in the browser. */
export function rawLink(link) {
  let u; try { u = new URL(String(link ?? "").trim()); } catch { fail("the link is not a web address: paste the address of the JSON file on GitHub"); } if (u.protocol !== "https:" || u.username || u.password || u.port) fail("the link must start with https:// and hold no sign-in");
  const h = u.hostname.toLowerCase(), seg = u.pathname.split("/").filter(Boolean); if (HOSTS.has(h)) { if (u.search) fail("this link holds a token (it is a private file): download the file and import it instead", "private"); return `https://${h}${u.pathname}`; }
  if (h === "github.com" || h === "www.github.com") { if (seg.length >= 5 && ["blob", "raw"].includes(seg[2])) return `https://raw.githubusercontent.com/${seg[0]}/${seg[1]}/${seg.slice(3).join("/")}`; fail("open the JSON file itself on GitHub and copy that address (it has /blob/ in it)"); }
  if (h === "gist.github.com") { if (seg.length >= 2) return `https://gist.githubusercontent.com/${seg[0]}/${seg[1]}/raw`; fail("copy the address of the gist (gist.github.com/<name>/<number>)"); }
  fail(`links are read from GitHub only (github.com, raw.githubusercontent.com or a gist), not from ${h}: download the file and import it instead`, "host");
}
/** { text, workflow, from, name } of a link. Throws { code } with what to do. */
export async function readCommandLink(link, { fetchImpl = fetch } = {}) {
  const url = rawLink(link); let r; try { r = await fetchImpl(url, { redirect: "error", headers: { Accept: "application/json, text/plain" }, signal: AbortSignal.timeout(30000) }); } catch (e) { fail(`GitHub could not be reached (${e.name === "TimeoutError" ? "no answer in 30 s" : e.cause?.code || e.message}): check the internet connection of this PC, or download the file and import it`, "unreachable"); }
  if (r.status === 404) fail("GitHub has no such public file: check the link. A private repository can't be read from here: download the file and import it", "not_found"); if (!r.ok) fail(`GitHub answered HTTP ${r.status}`, "github_error"); if (Number(r.headers.get("content-length")) > MAX) fail("the file is larger than 8 MB", "too_large");
  const parts = []; let n = 0; for await (const c of r.body) { n += c.length; if (n > MAX) fail("the file is larger than 8 MB", "too_large"); parts.push(c); } const text = Buffer.concat(parts).toString("utf8").replace(/^\uFEFF/, ""); let workflow; try { workflow = JSON.parse(text); } catch (e) { fail(`the file at this link is not JSON: ${String(e.message).slice(0, 120)}`, "not_json"); }
  if (!workflow || typeof workflow !== "object") fail("the file at this link is not a command file", "not_json"); return { text, workflow, from: url, name: decodeURIComponent(url.split("/").pop() || "link") };
}

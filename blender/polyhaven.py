# Download Poly Haven (CC0) assets into the current folder (the BIMja Render asset cache), keeping relative texture paths; md5-checked.
# SPDX-License-Identifier: GPL-3.0-or-later
import json, sys, os, hashlib, urllib.request
def get(url): 
    req = urllib.request.Request(url, headers={"User-Agent": "BIMja-render/1.0 (+https://github.com/2026bimjaAIrevOULUTON/BIMja-platform)"})
    with urllib.request.urlopen(req, timeout=120) as r: return r.read()
def fetch(aid, kind, res="1k", fmt=None, root="."):
    files = json.loads(get(f"https://api.polyhaven.com/files/{aid}"))
    d = os.path.join(root, aid); os.makedirs(d, exist_ok=True)
    if kind == "hdri":
        e = files["hdri"][res]["hdr"]; p = os.path.join(d, f"{aid}_{res}.hdr")
        if not os.path.exists(p): open(p, "wb").write(get(e["url"]))
        return p
    if kind == "texture":
        out = {}
        for m in ["Diffuse", "nor_gl", "Rough", "Displacement", "AO", "arm"]:
            if m in files and res in files[m]:
                e = files[m][res].get("jpg") or files[m][res].get("png") or files[m][res].get("exr")
                p = os.path.join(d, os.path.basename(e["url"]))
                if not os.path.exists(p): open(p, "wb").write(get(e["url"]))
                out[m] = p
        return out
    fmt = fmt or "blend"; e = files[fmt][res][fmt]; p = os.path.join(d, os.path.basename(e["url"]))
    if not os.path.exists(p):
        b = get(e["url"]); assert hashlib.md5(b).hexdigest() == e["md5"], aid; open(p, "wb").write(b)
    for rel, inc in e.get("include", {}).items():
        q = os.path.join(d, rel); os.makedirs(os.path.dirname(q), exist_ok=True)
        if not os.path.exists(q): open(q, "wb").write(get(inc["url"]))
    return p
if __name__ == "__main__":
    kind, res = sys.argv[1], sys.argv[2]
    for a in sys.argv[3:]: print(a, fetch(a, kind, res))

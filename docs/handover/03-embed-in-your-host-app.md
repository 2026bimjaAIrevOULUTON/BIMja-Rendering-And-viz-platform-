# 03. Put the studio inside your host app

**Assistant use: one command and one short prompt.** Skip this step if launching the studio from the clone is enough (see the
README): that needs no code in your host app at all.

## a. Copy the files (a script, not the assistant)

From the BIMja Render clone:

```powershell
powershell -ExecutionPolicy Bypass -File docs\handover\copy-to-host.ps1 -HostRepo C:\path\to\your-host-app -Into vendor\bimja
```

It copies the `studio` and `server` groups from `manifest.json` into `vendor\bimja\` (same relative paths) and writes
`vendor\bimja\BIMJA-VERSION.txt` with the commit it came from. `-DryRun` lists the files first.

Your host app also needs `three` 0.187 in its own `node_modules` to work offline (`npm install three@0.187.0`); without it the
studio loads that exact version from the jsDelivr CDN.

## b. Mount it (the one prompt)

If your host app has a Node server (plain `http`, Express, Fastify with `raw` handlers):

```text
In <your server file>, import { bimjaStudioHandler } from "./vendor/bimja/src/bimja-host-routes.js" and create
const bimja = bimjaStudioHandler({ mount: "/bimja", projectsRoot: "<folder for .bimja files>", threeDir: "./node_modules/three" });
Call it first for every request: if (await bimja(req, res)) return;  (Express: app.use((req, res, next) => bimja(req, res).then((d) => d || next(), next));)
Do not edit any file under vendor/bimja. Add a link or menu item "Rendering studio" that opens /bimja/render.html.
```

If your host app is not a Node server, do not port anything: start the studio beside it
(`node C:\BIMja\bimja-render\bin\bimja-render.mjs studio`, from the clone step 01 made) and link to `http://127.0.0.1:7788/render.html`.

Access: by default the mounted studio has no token, because your host app already decides who can open its pages. Pass
`token: "<secret>"` to require one (then open `/bimja/render.html#token=<secret>`).

## Check

- `http://127.0.0.1:<your port>/bimja/render.html` opens the studio; other paths are still your app's.
- **Library** lists files from `projectsRoot` and the add-in's export folder; `pavilion.bimja` from
  `vendor\bimja\studio\samples` opens with **Open** (the folder icon).
- The browser console has no errors.

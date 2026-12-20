# Handover: run and replicate the BIMja rendering studio with the least assistant work

**Simplest route, no assistant at all:** [START-HERE.md](../../START-HERE.md) at the top of the repository (download the zip,
double-click the add-in installer, double-click the studio launcher). This folder is for the Git-based setup and for
copying the studio into another app.

This folder is for setting BIMja's local rendering studio up on a Windows PC, and for copying it into another app (called
**your host app** here) with an assistant such as GitHub Copilot doing as little as possible. Every step is either a script
you run, or a short prompt whose job is to copy files and add a few lines, never to write the studio again.

The route:

```
Navisworks  --(add-in: BIMja tab > Export BIMja, whole or one file per model)-->  .bimja files
.bimja files  --(the studio's Library, Open or Add model)-->  local rendering studio on http://127.0.0.1:7788/render.html
```

No AI and no internet are needed to export, open or render. The chat box and agents stay optional.

## Steps

| Step | What | Assistant use |
|---|---|---|
| [01](01-run-the-studio.md) | Clone, install, build the add-in, open the studio: `setup.ps1` | none (or one prompt: "run this script") |
| [02](02-export-and-open.md) | Export .bimja from Navisworks and open it | none |
| [03](03-embed-in-your-host-app.md) | Copy the studio into your host app and mount it under `/bimja` | one copy command and one short prompt |
| [04](04-acceptance.md) | Acceptance checks, and what to record on a real model | none |
| [05](05-updating.md) | Taking later BIMja updates into your host app | one command per update |

Files here:

- `setup.ps1`: the one-command setup (clone or update, npm install, build and install the add-in, start the studio).
- `copy-to-host.ps1` and `manifest.json`: copy exactly the listed files into your host app, keeping their relative places.
- The numbered steps above, each with the prompt to paste where one is needed and the checks that say it worked.

## Rules for the assistant (paste once at the start of a session)

```text
You are wiring in files copied from BIMja Render. Do not rewrite, reformat or "improve" any copied file under vendor/bimja.
Only add the lines the step asks for in our own files. Do not install packages other than the ones named in the step.
Stop and ask if a step's check fails.
```

## Keeping it light for the assistant

- Prefer step 01 alone: the studio runs from the cloned repository as it is; your host app only needs a link or a button
  that runs `node <clone>\bin\bimja-render.mjs studio` and opens the address it prints. That is zero code to replicate.
- Only when the studio has to live inside your host app's own server, do step 03 (copy, then one handler).
- Each prompt names the exact files and lines. If an assistant proposes more than that, say no.

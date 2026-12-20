# 01. Run the studio on this PC

**Assistant use: none.** If you prefer, paste the prompt at the end.

Needs once: Git, Node.js 20 or newer, and for the Navisworks add-in the .NET SDK 8. On Windows:

```powershell
winget install Git.Git; winget install OpenJS.NodeJS.LTS; winget install Microsoft.DotNet.SDK.8
```

Then, from any folder (close Navisworks first, so the add-in can be installed):

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.ps1` clones BIMja Render into `C:\BIMja\bimja-render` (or updates it), runs `npm install`, builds and installs the
add-in for Navisworks Manage 2025 (`-NavisworksVersion 2026`, `-Product Simulate`, or `-SkipAddin` when there is no
Navisworks), runs the .bimja checks, and starts the studio. It prints a link like
`http://127.0.0.1:7788/render.html#token=...` and opens it.

Every later start: `node C:\BIMja\bimja-render\bin\bimja-render.mjs studio` (or `npm run studio` in that folder).

## Check

- The studio opens with a bar of icon buttons at the top (New, Open, Add model, Library, ...) and Materials / Photo / Video.
- **Open** with `C:\BIMja\bimja-render\studio\samples\pavilion.bimja`: the pavilion appears, the right-hand counter
  shows `cells 1 of 1 in detail`, and clicking a part shows its properties.
- In Navisworks, the **BIMja** tab has **Connect**, **Export BIMja**, **Send / Update** and **Project** (on a Navisworks that cannot show the tab, the same four are on **Tool add-ins**).

## Prompt (only if you want the assistant to run it)

```text
Download https://raw.githubusercontent.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-/main/docs/handover/setup.ps1
to %TEMP%\bimja-setup.ps1 and run it with: powershell -ExecutionPolicy Bypass -File %TEMP%\bimja-setup.ps1
Do not change the script. Report the link it prints and the result of its checks.
```

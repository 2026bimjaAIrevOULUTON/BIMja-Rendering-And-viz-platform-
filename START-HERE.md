# Start here: BIMja local rendering studio on a Windows PC

Download, extract, double-click. No Git, no clone, no assistant and no AI. The studio runs on this PC only
(`http://127.0.0.1`), so models never leave it.

```
Navisworks  --BIMja tab: Export BIMja-->  .bimja files  --Open in-->  local rendering studio (browser, localhost)
```

## What the PC needs

| Needed | For | Admin rights? |
|---|---|---|
| Navisworks Manage or Simulate 2022 to 2027 | exporting .bimja | already installed |
| Node.js 20 or newer | running the studio | no: use the portable zip (step 3) if you can't install it |
| Chrome or Edge | the studio's page | already installed |
| FFmpeg (optional) | MP4 videos in browsers other than Edge and Chrome (those write MP4 on their own) | no: portable zip (step 3) |

The add-in compiles itself on your PC. If the .NET SDK is installed it is used; otherwise the installer asks once to
download Microsoft's C# compiler package (Microsoft.Net.Compilers.Toolset, about 10 MB, from nuget.org) into
`%LOCALAPPDATA%\BIMja\tools`. Nothing else is installed.

## Steps

1. **Download the zip.** On the repository page: **Code > Download ZIP**.
   Before extracting, right-click the zip > **Properties** > tick **Unblock** (if shown) > **OK**. Then **Extract All** to
   a folder of your own, for example `C:\BIMja\bimja-render`. Keep the whole folder together.

2. **Install the Navisworks add-in.** Close Navisworks. Double-click **`INSTALL-NAVISWORKS-ADDIN.cmd`**.
   It finds every Navisworks Manage / Simulate on the PC, compiles the add-in for each, and installs it as an Autodesk
   application bundle: `%APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle\`.
   Answer `y` if it asks to download the compiler package. Safe to run again.
   Every run is a clean reinstall: it first removes every copy of the BIMja add-in from the folders Navisworks loads
   add-ins from (also the older `BIMja.NavisworksBridge` one), so an old copy can never show in place of the new one.
   A copy it cannot remove (inside another add-in, or needing administrator rights) is listed at the end.
   It also moves an earlier rendering add-in (the one with the buttons *Export to Rendering Studio* and *Open Rendering
   Studio*) out of Navisworks' add-in folders into `%LOCALAPPDATA%\BIMja\removed-addins`, so only the BIMja buttons
   remain. Nothing is deleted: move the folder back to undo it, or run the installer with `-KeepOtherAddins` to leave
   it. A copy under `Program Files` needs administrator rights and is only listed.
   Keep this folder where it is after installing: the buttons start the studio from it.
   To see whether Navisworks picked it up: start Navisworks, then double-click **`CHECK-NAVISWORKS-ADDIN.cmd`**.

3. **Only if Node.js is not installed** (check: open Command Prompt and type `node -v`):
   - From nodejs.org, download the **Windows Binary (.zip)** for x64, version 20 or newer (LTS).
   - Extract it into this folder's `tools` folder and rename the extracted folder to `node`, so that
     `tools\node\node.exe` exists.
   - Optional, only for MP4 videos in a browser other than Edge or Chrome: download an FFmpeg build for Windows (for example the "release essentials" zip from
     gyan.dev), extract it into `tools` and rename it to `ffmpeg`, so that `tools\ffmpeg\bin\ffmpeg.exe` exists.

4. **Export from Navisworks.** Open your model. On the **BIMja** tab press **Export BIMja**.
   Select items first to export only those, or nothing for the whole model.
   - **Yes**: one .bimja file per loaded model (batches; the studio opens them together).
   - **No**: one .bimja file for everything.
   Files go to a new dated folder under `Documents\BIMja\navisworks-exports` (or a folder you pick).
   When it is done, the message has a line such as `Time: 48 s (geometry from Navisworks 31 s, properties 9 s, ...)`:
   that is where the export spent its time. If an export feels slow, send that line along.

5. **Start the studio.** Double-click **`START-RENDERING-STUDIO.cmd`**. It opens the studio in your browser and prints
   the link (`http://127.0.0.1:7788/render.html#token=...`). Keep its window open while you work; close it to stop.

6. **Open and render.** In the studio: **Library** (top bar) lists your exports: tick one and **Open**, then tick the
   next and **Add to scene**, one model at a time. (Or the **Open** and **Add model** buttons, to pick files in
   Explorer.) Then **Materials** (automatic materials, a library of 150 materials, change or edit the material of
   what you select), **Photo** (JPG or PNG images) and **Video** (stops
   along a strip, rendered as an MP4). The bar over the model changes the display style (Realistic, White model,
   Hidden line, Illustration, X-ray; keys 1 to 5) and the light; when you stop moving, the picture sharpens by itself.
   Drag turns the model around the point you grab, the wheel zooms towards the pointer, the middle button pans. In the
   model tree, Ctrl-click and Shift-click select several rows (also across models): **Change material** then gives
   them all one material. **Interior** cuts the model with a section box and turns a line you draw on the floor plan
   into a steady walk; **Timeline** puts videos, section moves and walks one after another into one MP4. The **{ }** button imports a JSON command file written by a chat assistant (materials, views, camera paths, renders) and shows what it will do before it runs; **Save path** and **Load path** in Video keep a camera path as a file. Outputs go to the `renders` folder here. The studio's own guide: [docs/RENDER-STUDIO.md](docs/RENDER-STUDIO.md).

The other buttons on the **BIMja** tab:

- **Connect** opens the studio for you (it starts `START-RENDERING-STUDIO.cmd` when the studio is not running) and
  links Navisworks to it. In the studio, **Materials > Sync from Navisworks** then reads the model's materials as
  they are in Navisworks now (what is selected in Navisworks, else what was exported): the Autodesk materials you
  assigned there come across by name.
- **Send / Update** looks again at what the studio already has from this model, plus what is selected now, and
  sends only the model files that are new or changed (also a changed material). Unchanged files are not exported
  again, so it is quick. Models with the same name are replaced in the studio; materials, light, views and videos
  set there are kept. It never sends the whole model without asking.
- **Project** saves the Navisworks file, the export and the studio setup together as one `.BIMjaApp` file, and opens
  one again: Navisworks opens the model and the studio opens in the browser with the same scene.

To check the studio before you have an export: **Open** (the folder icon) > `studio\samples\pavilion.bimja`.

## Updating later

Download the new zip, extract it to a new folder (or over the old one), and run the two `.cmd` files again. Your exports
stay in Documents; to keep studio scenes and renders, copy `projects` and `renders` from the old folder.

## Removing

Double-click **`UNINSTALL-NAVISWORKS-ADDIN.cmd`** (close Navisworks first), then delete the folder.
`%LOCALAPPDATA%\BIMja\tools` holds the compiler package and can be deleted too.

## Troubleshooting

| What you see | What to do |
|---|---|
| Windows protected your PC / "unknown publisher" when double-clicking a `.cmd` | The zip was not unblocked. Click **More info > Run anyway**, or delete the folder, unblock the zip (step 1) and extract again. |
| `running scripts is disabled on this system` or `is not digitally signed` | Your PC's policy blocks PowerShell scripts even with Bypass. Ask IT to allow it for this folder, or build the add-in on a PC that can, and copy the whole `%APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle` folder from that PC to the same place on yours (same Navisworks year). The studio launcher does not use PowerShell. |
| `Navisworks is running` | Save, close Navisworks (check Task Manager for `Roamer.exe`), run the installer again. |
| `No Navisworks Manage or Simulate found` | Navisworks is installed somewhere else. In Command Prompt, in this folder: `INSTALL-NAVISWORKS-ADDIN.cmd -NavisworksDir "D:\Apps\Navisworks Manage 2026"` |
| `The download failed` (compiler package) | Your network blocks nuget.org. On any PC, download https://www.nuget.org/api/v2/package/Microsoft.Net.Compilers.Toolset/4.11.0 , put the `.nupkg` file in this folder's `tools` folder, and run the installer again. |
| `Compiling the add-in ... failed` | Copy the messages above the line into an issue on the repository. Your Navisworks version may need a small change. `-Version 2026` installs one version only. |
| No **BIMja** tab in Navisworks, or a button is missing | The four buttons (Connect, Export BIMja, Send / Update, Project) are on the **BIMja** tab. If there is no BIMja tab, look on **Tool add-ins** at the right end of the ribbon (not Add-ins): the same four are there when this Navisworks could not show the tab. Seeing them in both places is harmless; please report it. A missing button means Navisworks is loading an older copy of the add-in: run the installer again (it removes older copies and lists any it could not). With Navisworks open, double-click **`CHECK-NAVISWORKS-ADDIN.cmd`**: it says whether Navisworks loaded the add-in and what to try. An add-in installed while Navisworks was open only loads at the next start. |
| Navisworks says the add-in could not be loaded | Run the installer again (it unblocks the DLL). If your company only allows signed add-ins, IT has to allow this folder. |
| `Node.js 20 or newer was not found` / `older than version 20` | Step 3: put the portable Node.js in `tools\node`. The launcher uses it before any other Node on the PC. |
| `address already in use` / the page does not open | Another program uses port 7788. Run `START-RENDERING-STUDIO.cmd 7790` from Command Prompt. |
| The page opens but stays empty or grey | Use Chrome or Edge. Open the full link the window printed (it has `#token=` at the end). Check that `vendor\three` exists in this folder. |
| The **Library** is empty | Your exports are in another folder: use **Open** or **Add model**, or set the environment variable `BIMJA_FILES` to that folder (several folders separated by `;`) and start the studio again. |
| Videos come out as PNG frames, not MP4 | Use Edge or Chrome (they write the MP4 themselves). In another browser FFmpeg is needed: step 3, then restart the studio. |
| A very large model opens slowly | Export in batches (Yes in step 4) and open the files of one folder together; the studio streams detail by area. |

Untested parts are listed in the pull request that added this page. Report problems as issues on the repository.

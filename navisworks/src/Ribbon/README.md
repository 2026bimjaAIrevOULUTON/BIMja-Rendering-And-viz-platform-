# The BIMja ribbon tab

Files Navisworks reads to show the **BIMja** tab (add-in 0.3.0 and later):

| File | What it is |
|---|---|
| `BIMjaRibbon.xaml` | The tab's layout: tab `ID_BIMja_Tab`, panels *Render Studio* (Connect, Export BIMja, Send / Update) and *Project*. The button ids are the command ids in `../Navisworks/Ribbon.cs`; CI checks that they match. |
| `BIMja<Name>_16.ico`, `BIMja<Name>_32.ico` | The button icons, small and large. |
| `BIMja<Name>.svg` | The drawings the icons are made from. |
| `make-icons.mjs` | Draws the icons again: `node navisworks/src/Ribbon/make-icons.mjs` (needs Playwright with Chromium). Run it after changing an `.svg`. |

Where they are installed: Navisworks looks for the layout next to the add-in's DLL and in `en-US\`, and for icons next to
the DLL and in `Images\`. The project file and both installers (`navisworks/install.ps1`, `windows/install-addin.ps1`)
copy them to all of these.

The add-in is compiled on each PC against that PC's Navisworks, so the ribbon code is behind two compile symbols:

- `BIMJA_RIBBON`: the tab itself (`CommandHandlerPlugin`, `RibbonLayout`, `RibbonTab`, `Command`).
- `BIMJA_HIDE`: the plain buttons on *Tool add-ins* hide when the BIMja tab is on the ribbon (`CanExecute` returning a
  hidden `CommandState`).

The installers try `BIMJA_RIBBON;BIMJA_HIDE`, then `BIMJA_RIBBON`, then neither, and keep the first build that compiles.
The four plain add-in buttons are always compiled, so the buttons are never lost. With `dotnet build`:
`-p:BimjaDefines=BIMJA_RIBBON` or `-p:BimjaDefines=none`.

Not yet seen in a real Navisworks: whether the tab shows, the icons at different display scalings, and the hiding of the
plain buttons.

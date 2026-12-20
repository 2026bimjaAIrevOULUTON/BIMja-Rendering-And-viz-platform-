# 05. Taking BIMja updates

**Assistant use: one command per update.**

1. Update the clone: `powershell -ExecutionPolicy Bypass -File docs\handover\setup.ps1 -NoStart` (pulls `main`, reinstalls,
   rebuilds the add-in; close Navisworks first).
2. If you embedded the studio, copy again: `docs\handover\copy-to-host.ps1 -HostRepo <your host app> -Into vendor\bimja`.
   The copy replaces the listed files only; `BIMJA-VERSION.txt` records the commit.
3. Commit `vendor\bimja` in your host app with the message `Update BIMja studio to <commit>`.

The assistant is not needed to read or merge the changes: `vendor\bimja` is never edited by hand, so a copy is always a
clean replace. If an update adds a file, it is in `manifest.json` and the copy picks it up; if it needs a new line in your
server, the release notes of that pull request say which.

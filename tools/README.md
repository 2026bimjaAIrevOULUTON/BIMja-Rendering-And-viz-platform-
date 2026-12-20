# tools

Optional portable programs for the Windows launchers (see START-HERE.md, step 3). Nothing here is committed except
this note.

- `tools\node\node.exe`: portable Node.js 20+ (the "Windows Binary (.zip)" from nodejs.org, folder renamed to `node`).
  START-RENDERING-STUDIO.cmd uses it before any Node.js on the PC.
- `tools\ffmpeg\bin\ffmpeg.exe`: portable FFmpeg, so videos are saved as MP4.
- `microsoft.net.compilers.toolset.4.11.0.nupkg`: the C# compiler package, for PCs that cannot reach nuget.org.
  INSTALL-NAVISWORKS-ADDIN.cmd picks it up from here.

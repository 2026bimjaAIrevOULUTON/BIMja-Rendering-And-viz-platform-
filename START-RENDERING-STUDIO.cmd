@echo off
rem Double-click to start the BIMja local rendering studio. No internet, no AI, no administrator rights. See START-HERE.md.
rem   START-RENDERING-STUDIO.cmd            the studio on http://127.0.0.1:7788 (opens in your browser)
rem   START-RENDERING-STUDIO.cmd 7790       another port, if 7788 is taken
rem Node.js 20 or newer is needed: installed normally, or the portable zip from nodejs.org extracted into tools\node
rem (so that tools\node\node.exe exists). FFmpeg (for MP4 videos) is optional: tools\ffmpeg\bin\ffmpeg.exe or on PATH.
setlocal EnableExtensions
title BIMja Rendering Studio
set "HERE=%~dp0"
set "PORT=%~1"
if "%PORT%"=="" set "PORT=7788"

rem --- Node.js: the portable copy in tools first, then the one on PATH ---
set "NODE="
if exist "%HERE%tools\node\node.exe" set "NODE=%HERE%tools\node\node.exe"
if not defined NODE for /d %%D in ("%HERE%tools\node-v*-win-x64") do if exist "%%~fD\node.exe" set "NODE=%%~fD\node.exe"
if not defined NODE for %%N in (node.exe) do if not "%%~$PATH:N"=="" set "NODE=%%~$PATH:N"
if not defined NODE goto :nonode
"%NODE%" -e "process.exit(+process.versions.node.split('.')[0] >= 20 ? 0 : 1)"
if errorlevel 1 goto :oldnode

rem --- FFmpeg for MP4 videos (optional; without it the studio keeps the video's frames as PNG) ---
if exist "%HERE%tools\ffmpeg\bin\ffmpeg.exe" set "PATH=%HERE%tools\ffmpeg\bin;%PATH%"
if exist "%HERE%tools\ffmpeg\ffmpeg.exe" set "PATH=%HERE%tools\ffmpeg;%PATH%"
for /d %%D in ("%HERE%tools\ffmpeg-*") do if exist "%%~fD\bin\ffmpeg.exe" set "PATH=%%~fD\bin;%PATH%"

rem --- The add-in writes to Documents\BIMja\navisworks-exports; Documents may be moved (OneDrive), so tell the studio where ---
set "DOCS="
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders" /v Personal 2^>nul ^| find "Personal"') do set "DOCS=%%B"
if not defined DOCS set "DOCS=%USERPROFILE%\Documents"
if defined BIMJA_FILES (set "BIMJA_FILES=%DOCS%\BIMja\navisworks-exports;%BIMJA_FILES%") else (set "BIMJA_FILES=%DOCS%\BIMja\navisworks-exports")

if not exist "%HERE%bin\bimja-render.mjs" goto :incomplete
if not exist "%HERE%vendor\three\build\three.module.js" if not exist "%HERE%node_modules\three\build\three.module.js" echo Note: vendor\three is missing, so the studio will try to load three.js from the internet.

echo.
echo BIMja Rendering Studio
echo   Node.js: %NODE%
where ffmpeg >nul 2>nul && (echo   FFmpeg: found, videos are saved as MP4) || (echo   FFmpeg: not found, videos are saved as PNG frames ^(see START-HERE.md^))
echo   Your .bimja exports: %DOCS%\BIMja\navisworks-exports ^(the studio's Library lists them^)
echo   Keep this window open while you work. Close it, or press Ctrl+C, to stop the studio.
echo.
cd /d "%HERE%"
"%NODE%" "%HERE%bin\bimja-render.mjs" studio --port %PORT%
if errorlevel 1 (
  echo.
  echo The studio stopped with an error. If the message says the address is in use, run: START-RENDERING-STUDIO.cmd 7790
  pause
)
exit /b %ERRORLEVEL%

:nonode
echo.
echo Node.js 20 or newer was not found.
echo Either install it ^(Node.js LTS from nodejs.org, or: winget install OpenJS.NodeJS.LTS^),
echo or, with no administrator rights: download the "Windows Binary (.zip)" for x64 from nodejs.org,
echo extract it into "%HERE%tools" and rename the folder to "node", so that this file exists:
echo   %HERE%tools\node\node.exe
echo Then double-click START-RENDERING-STUDIO.cmd again.
pause
exit /b 1

:oldnode
echo.
echo The Node.js found is older than version 20: %NODE%
echo Put the portable Node.js 20+ zip into tools\node ^(see START-HERE.md^), which this script uses first.
pause
exit /b 1

:incomplete
echo.
echo bin\bimja-render.mjs is missing. Extract the whole zip ^(not only some files^) and run this from the extracted folder.
pause
exit /b 1

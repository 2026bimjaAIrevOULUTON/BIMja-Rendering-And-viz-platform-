@echo off
rem Double-click to install the BIMja add-in for Navisworks (no administrator rights needed). See START-HERE.md.
rem Close Navisworks first. Extra options are passed on, e.g.:  INSTALL-NAVISWORKS-ADDIN.cmd -Version 2026
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\install-addin.ps1" %*
exit /b %ERRORLEVEL%

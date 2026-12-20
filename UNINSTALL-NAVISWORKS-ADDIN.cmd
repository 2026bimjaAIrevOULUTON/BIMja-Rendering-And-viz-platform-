@echo off
rem Double-click to remove the BIMja add-in from every Navisworks version for this Windows user. See START-HERE.md.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\install-addin.ps1" -Uninstall %*
exit /b %ERRORLEVEL%

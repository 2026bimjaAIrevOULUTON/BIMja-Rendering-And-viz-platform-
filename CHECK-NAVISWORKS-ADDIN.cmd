@echo off
rem Double-click, with Navisworks open, to see whether Navisworks has loaded the BIMja add-in and where its buttons are. Changes nothing. See START-HERE.md.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\check-addin.ps1" %*
exit /b %ERRORLEVEL%

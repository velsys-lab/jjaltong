@echo off
setlocal
cd /d "%~dp0"

if exist "node_modules\electron\dist\electron.exe" (
  start "" "node_modules\electron\dist\electron.exe" .
  exit /b 0
)

echo Electron is not installed yet.
echo.
echo If Node.js is installed, open Command Prompt in this folder and run:
echo npm install
echo.
echo Then double-click this file again.
echo.
pause

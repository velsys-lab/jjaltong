@echo off
setlocal
cd /d "%~dp0"

if exist "node_modules\electron\dist\electron.exe" (
  start "짤통" "node_modules\electron\dist\electron.exe" .
  exit /b 0
)

echo 짤통을 실행할 Electron이 아직 설치되어 있지 않습니다.
echo.
echo If Node.js is installed, open Command Prompt in this folder and run:
echo npm install
echo.
echo Then double-click this file again to start 짤통.
echo.
pause

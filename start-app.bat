@echo off
setlocal
cd /d "%~dp0"

echo ==============================
echo JjalTong developer start
echo ==============================
echo.
echo This batch file is for development/testing.
echo For normal use, run the packaged exe from GitHub Releases or dist.
echo.

if not exist "package.json" (
    echo [ERROR] package.json not found.
    echo This file must be run inside the project folder.
    echo.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed.
    echo Install Node.js LTS, then run this file again.
    echo.
    pause
    exit /b 1
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm was not found.
    echo Please check your Node.js installation.
    echo.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo node_modules not found.
    echo Running npm install...
    echo.

    call npm.cmd install
    if errorlevel 1 (
        echo.
        echo [ERROR] npm install failed.
        echo.
        pause
        exit /b 1
    )
)

echo.
echo Starting app...
echo.

call npm.cmd start

if errorlevel 1 (
    echo.
    echo [ERROR] App failed to start.
    echo.
    pause
    exit /b 1
)

endlocal

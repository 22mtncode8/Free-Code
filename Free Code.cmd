@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "NODE_OPTIONS="
set "NODE_PATH="
if exist "%~dp0node.exe" (
  "%~dp0node.exe" src/start.mjs --desktop
) else (
  where.exe node.exe >nul 2>nul || goto missing
  node.exe src/start.mjs --desktop
)
if errorlevel 1 goto failed
exit /b 0
:missing
echo Node.js 22.16 or newer is required. https://nodejs.org/
:failed
pause
exit /b 1

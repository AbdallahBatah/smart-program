@echo off
rem Gets the latest version from GitHub and restarts the program. Data in the "data" folder is not touched.
setlocal
cd /d "%~dp0.."
where git >nul 2>nul
if errorlevel 1 (
  echo Git is not installed. Install "Git for Windows" from https://git-scm.com then run update.bat again.
  pause
  exit /b 1
)
git pull --ff-only
if errorlevel 1 (
  echo Update failed. Nothing was changed. Send this message to support.
  pause
  exit /b 1
)
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"
timeout /t 2 >nul
wscript.exe "%~dp0start.vbs"
echo Updated and restarted.
endlocal

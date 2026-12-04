@echo off
rem One-time setup on the pharmacy PC: checks Node.js, creates the desktop icon and starts the program with Windows.
setlocal
cd /d "%~dp0.."
if not exist data mkdir data

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Trying to install it with winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo If the installation finished, CLOSE this window and run install.bat again.
  echo If it failed, download Node.js 22 or newer from https://nodejs.org and install it, then run install.bat again.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo This program needs Node.js 22.13 or newer. Installed version:
  node -v
  echo Download the current version from https://nodejs.org , install it, then run install.bat again.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$w = New-Object -ComObject WScript.Shell;" ^
  "$root = (Resolve-Path '.').Path;" ^
  "$s = $w.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Pharmacy.lnk'); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"' + $root + '\windows\start.vbs\"'; $s.WorkingDirectory = $root; $s.Save();" ^
  "$b = $w.CreateShortcut([Environment]::GetFolderPath('Startup') + '\Pharmacy-background.lnk'); $b.TargetPath = 'wscript.exe'; $b.Arguments = '\"' + $root + '\windows\start.vbs\" /background'; $b.WorkingDirectory = $root; $b.Save();"

echo.
echo Done. A "Pharmacy" icon is on the desktop, and the program starts with Windows.
echo Opening the program now...
wscript.exe "%~dp0start.vbs"
endlocal

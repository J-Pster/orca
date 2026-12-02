@echo off
rem Fork-only: start this checkout in dev mode (profile %APPDATA%\orca-dev, side by side with the installed app).
rem Puts the newest nvm Node 24 first on PATH for this window only, so the machine default stays untouched.
setlocal
for /f "delims=" %%d in ('dir /b /ad /o-n "%NVM_HOME%\v24.*" 2^>nul') do if not defined NODE24 set "NODE24=%NVM_HOME%\%%d"
if not defined NODE24 (
  echo Node 24 not found under %NVM_HOME%. Run: nvm install 24
  exit /b 1
)
set "PATH=%NODE24%;%PATH%"
cd /d "%~dp0.."
call pnpm dev %*

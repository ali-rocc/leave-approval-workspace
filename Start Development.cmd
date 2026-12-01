@echo off
cd /d "%~dp0"
node scripts/demo.mjs start
if errorlevel 1 pause

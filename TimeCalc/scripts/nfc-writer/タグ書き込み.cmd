@echo off
chcp 65001 >nul
cd /d "%~dp0..\.."
call npx tsx scripts\nfc-writer\write-tag.ts %*
echo.
pause

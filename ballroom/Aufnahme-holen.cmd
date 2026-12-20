@echo off
call "%~dp0Start-Walzer.cmd" --pull
if errorlevel 1 exit /b 1
pause

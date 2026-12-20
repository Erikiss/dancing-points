@echo off
setlocal
set "FOUND="
set "PYTHONUTF8=1"
if /i "%~1"=="--usb" (title Dancing Points - Quest USB) else (title Dancing Points - Wiener Walzer)
if defined DP_PYTHON (
  call :tryPython "%DP_PYTHON%"
  if defined FOUND goto run
  echo DP_PYTHON ist kein nutzbares Python ab 3.10.
  goto error
)
for %%P in (py python python3) do (
  call :tryPython "%%P"
  if defined FOUND goto run
)
call :tryPython "%~dp0tools\python\python.exe"
if defined FOUND goto run
for /D %%P in ("%LocalAppData%\Programs\Python\Python3*" "%ProgramFiles%\Python3*") do (
  call :tryPython "%%~P\python.exe"
  if defined FOUND goto run
)
echo Python ab 3.10 fehlt. https://www.python.org/downloads/windows/
echo Optional DP_PYTHON auf den Pfad zur python.exe setzen.
goto error

:tryPython
set "OPT="
if /i "%~1"=="py" set "OPT=-3"
"%~1" %OPT% -c "import sys; sys.exit(not sys.version_info[:2] >= (3,10))" >nul 2>nul
if not errorlevel 1 set "FOUND=%~1"
exit /b

:run
"%FOUND%" %OPT% "%~dp0launcher.py" "%~1"
if errorlevel 1 goto error
exit /b 0

:error
echo.
pause
exit /b 1

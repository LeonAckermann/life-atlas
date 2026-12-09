@echo off
rem Life Atlas for Windows: double-click this file. The first time it sets itself up (a few minutes),
rem then it opens Life Atlas in your browser. Keep this window open while you use it; close it to stop.
setlocal
cd /d "%~dp0"
title Life Atlas
set "PY="
py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1 && set "PY=py -3"
if not defined PY (python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1 && set "PY=python")
if not defined PY goto nopython
%PY% launch.py %*
if errorlevel 1 pause
exit /b

:nopython
echo.
echo   Life Atlas needs Python 3.10 or newer.
echo   Get it from https://www.python.org/downloads/ and tick "Add python.exe to PATH" while installing
echo   (or, in a terminal: winget install Python.Python.3.13), then double-click start.bat again.
echo.
start "" "https://www.python.org/downloads/windows/"
pause

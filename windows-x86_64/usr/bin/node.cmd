@echo off
rem Node.js command line on MochiBerry (no Node.js installed): see lib\mochiberry\node
setlocal
set "MOCHI_NODE_BIN=%~dp0node.cmd"
if not defined MBJS_NODE_LIB set "MBJS_NODE_LIB=%~dp0..\lib\mochiberry\node"
"%~dp0mbjs.exe" -m "%~dp0..\lib\mochiberry\node\_run.js" %*
exit /b %ERRORLEVEL%

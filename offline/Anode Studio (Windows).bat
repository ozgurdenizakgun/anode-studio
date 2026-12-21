@echo off
rem Serves the app on this computer only (127.0.0.1) and opens it in the browser.
title Anode Studio
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1" "%~dp0app"
if errorlevel 1 pause

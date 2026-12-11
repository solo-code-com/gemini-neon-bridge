@echo off
setlocal EnableDelayedExpansion
title MCP - Thu muc duoc doc
cd /d "%~dp0"

set "PY=%~dp0mcp-server\.venv\Scripts\python.exe"
set "CLI=%~dp0mcp-server\manage_roots.py"

if not exist "%PY%" (
  echo [LOI] Khong thay Python venv: %PY%
  pause
  exit /b 1
)

:menu
cls
echo ==========================================================
echo    THU MUC DUOC GEMINI DOC  (chi-doc)
echo ==========================================================
"%PY%" "%CLI%" list
echo.
echo    1. Them thu muc (chon bang hop thoai)
echo    2. Xoa thu muc
echo    3. Thoat
echo.
set "CH="
set /p "CH=Chon [1-3]: "
if "%CH%"=="1" goto add
if "%CH%"=="2" goto remove
if "%CH%"=="3" exit /b 0
goto menu

:add
echo.
set "ALIAS="
set /p "ALIAS=Nhan ngan (a-z, vd docs): "
if "%ALIAS%"=="" goto menu

set "FOLDER="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Chon thu muc cho Gemini doc (chi-doc)'; $d.ShowNewFolderButton = $true; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }"`) do set "FOLDER=%%P"

if "%FOLDER%"=="" (
  echo [i] Da huy.
  ping -n 3 127.0.0.1 >nul
  goto menu
)

"%PY%" "%CLI%" add "%ALIAS%" "%FOLDER%"
echo.
pause
goto menu

:remove
echo.
set "ALIAS="
set /p "ALIAS=Nhan can xoa: "
if not "%ALIAS%"=="" "%PY%" "%CLI%" remove "%ALIAS%"
echo.
pause
goto menu

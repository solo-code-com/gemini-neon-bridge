@echo off
setlocal EnableDelayedExpansion
title MCP Dashboard
cd /d "%~dp0"

set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong thay node trong PATH. Cai Node.js 20+ truoc.
  pause
  exit /b 1
)

REM Neu dashboard da chay san, chi mo lai bang token hien tai (khong mo instance thu 2).
set "PID_DIR=%~dp0runtime_data"
if not exist "!PID_DIR!" mkdir "!PID_DIR!"
REM Khoa quyen runtime_data: file dashboard_token sinh luc chay thua huong ACL.
icacls "!PID_DIR!" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F" >nul 2>&1
REM .env.local chua token tunnel: khoa quyen neu da co.
if exist "%~dp0mcp-server\.env.local" icacls "%~dp0mcp-server\.env.local" /inheritance:r /grant:r "%USERNAME%:F" >nul 2>&1

REM --- Nap mcp-server\.env.local (cung file voi MCP/CLI) ---
if exist "%~dp0mcp-server\.env.local" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0mcp-server\.env.local") do (
    set "_k=%%A"
    if not "!_k:~0,1!"=="#" if not "%%B"=="" set "%%A=%%B"
  )
)

set "PORT=8099"
if defined DASHBOARD_PORT set "PORT=!DASHBOARD_PORT!"
set "TOKEN_FILE=!PID_DIR!\dashboard_token"
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul 2>nul
if not errorlevel 1 (
  if exist "%TOKEN_FILE%" (
    set /p TOK=<"%TOKEN_FILE%"
    echo Dashboard da chay tren cong %PORT% - mo lai bang token hien tai.
    start "" "http://127.0.0.1:%PORT%/?token=!TOK!"
    exit /b 0
  )
  echo [LOI] Cong %PORT% dang bi tien trinh khac chiem.
  pause
  exit /b 1
)

echo ==========================================================
echo   MCP DASHBOARD - chi chay tren 127.0.0.1
echo ==========================================================
echo.
echo Trinh duyet se tu mo. Dong cua so nay = tat dashboard.
echo KHONG mo port nay ra Internet / Cloudflare Tunnel.
echo.

node "%~dp0context-packer\dashboard\server.js" %*
if errorlevel 1 pause

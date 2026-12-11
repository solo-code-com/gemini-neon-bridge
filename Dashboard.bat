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
set "PORT=8099"
set "TOKEN_FILE=%~dp0runtime_data\dashboard_token"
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

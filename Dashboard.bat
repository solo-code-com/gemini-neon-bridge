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

echo ==========================================================
echo   MCP DASHBOARD - chi chay tren 127.0.0.1
echo ==========================================================
echo.
echo Trinh duyet se tu mo. Dong cua so nay = tat dashboard.
echo KHONG mo port nay ra Internet / Cloudflare Tunnel.
echo.

node "%~dp0context-packer\dashboard\server.js" %*
if errorlevel 1 pause

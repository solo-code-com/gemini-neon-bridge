@echo off
setlocal EnableDelayedExpansion
title Gemini Local ReadOnly MCP Server
cd /d "%~dp0"

REM --- Nap cau hinh rieng cua may nay (token tunnel, host, port) ---
if exist ".env.local" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env.local") do (
    set "_k=%%A"
    if not "!_k:~0,1!"=="#" if not "%%B"=="" set "%%A=%%B"
  )
)

set "CLOUDFLARED=C:\Program Files (x86)\cloudflared\cloudflared.exe"
if not exist "%CLOUDFLARED%" set "CLOUDFLARED=cloudflared"
set "TUNNEL_CFG=%USERPROFILE%\.cloudflared\neon-mcp.yml"

if exist "%TUNNEL_CFG%" (
  REM Cach chinh: ingress khai bao trong file local -> khong phu thuoc dashboard.
  start "Cloudflare Tunnel (neon-mcp)" cmd /k ""%CLOUDFLARED%" tunnel --config "%TUNNEL_CFG%" run"
) else (
  if defined CF_TUNNEL_TOKEN (
    REM Fallback: tunnel token, ingress phai khai bao tren dashboard (Public Hostname).
    start "Cloudflare Tunnel (neon-mcp)" cmd /k ""%CLOUDFLARED%" tunnel run --token !CF_TUNNEL_TOKEN!"
  ) else (
    echo [warn] Khong co "%TUNNEL_CFG%" va khong thay CF_TUNNEL_TOKEN - chi chay server noi bo.
  )
)

echo.
echo MCP_PUBLIC_HOST=%MCP_PUBLIC_HOST%
echo MCP_PORT=%MCP_PORT%
echo.
".venv\Scripts\python.exe" readonly_mcp.py
pause

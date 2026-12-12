@echo off
setlocal EnableDelayedExpansion
title Solo-Code-ReadLocal MCP - Start
cd /d "%~dp0"

set "REPO=%~dp0"
set "MCP_DIR=%~dp0mcp-server"
set "PY=%MCP_DIR%\.venv\Scripts\python.exe"
set "CFG=%USERPROFILE%\.cloudflared\neon-mcp.yml"
set "CLOUDFLARED=C:\Program Files (x86)\cloudflared\cloudflared.exe"
if not exist "%CLOUDFLARED%" set "CLOUDFLARED=cloudflared"
set "PID_DIR=%~dp0runtime_data"
set "MCP_PORT=8091"

REM --- Nap mcp-server\.env.local ---
if exist "%MCP_DIR%\.env.local" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%MCP_DIR%\.env.local") do (
    set "_k=%%A"
    if not "!_k:~0,1!"=="#" if not "%%B"=="" set "%%A=%%B"
  )
)

if not exist "%PY%" (
  echo [LOI] Khong thay Python venv:
  echo       %PY%
  echo.
  echo Chay 1 lan:
  echo       cd mcp-server
  echo       python -m venv .venv
  echo       .venv\Scripts\pip install -r requirements.txt
  echo.
  pause
  exit /b 1
)

if not exist "!PID_DIR!" mkdir "!PID_DIR!"

REM --- Khoa quyen file trang thai/secret tren Windows (NTFS ACL) ---
REM Runtime dir truoc, de file sinh luc chay (dashboard_token) thua huong quyen.
icacls "!PID_DIR!" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F" >nul 2>&1
for %%F in (
  "%MCP_DIR%\.env.local"
  "%MCP_DIR%\.oauth_state.json"
  "%MCP_DIR%\.oauth_enroll"
  "%MCP_DIR%\.secret_key"
  "%MCP_DIR%\audit.log"
  "%MCP_DIR%\audit.log.1"
  "!PID_DIR!\dashboard_token"
) do (
  if exist %%F icacls %%F /inheritance:r /grant:r "%USERNAME%:F" >nul 2>&1
)

echo ============================================================
echo   SOLO-CODE-READLOCAL MCP  -  !MCP_PUBLIC_HOST!
echo ============================================================
echo.

REM --- Server: bo qua neu cong da co nguoi nghe ---
set "LISTENING="
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":%MCP_PORT% .*LISTENING"') do set "LISTENING=1"

if defined LISTENING (
  echo [i] Server da chay san tren cong %MCP_PORT%.
) else (
  echo [1/2] Dang mo MCP server...
  powershell -NoProfile -Command "$p = Start-Process -FilePath '!PY!' -ArgumentList @('!MCP_DIR!\readonly_mcp.py') -WorkingDirectory '!MCP_DIR!' -WindowStyle Minimized -PassThru; Set-Content -Path '!PID_DIR!\mcp.pid' -Value $p.Id"
)

REM --- Tunnel: bo qua neu cloudflared da chay ---
tasklist /fi "imagename eq cloudflared.exe" 2>nul | find /i "cloudflared.exe" >nul
if errorlevel 1 (
  if exist "!CFG!" (
    echo [2/2] Dang mo Cloudflare Tunnel...
    powershell -NoProfile -Command "$p = Start-Process -FilePath '!CLOUDFLARED!' -ArgumentList @('tunnel','--config','!CFG!','run') -WindowStyle Minimized -PassThru; Set-Content -Path '!PID_DIR!\tunnel.pid' -Value $p.Id"
  ) else (
    if defined CF_TUNNEL_TOKEN (
      echo [2/2] Khong thay file cau hinh, chay bang token qua bien moi truong...
      set "TUNNEL_TOKEN=!CF_TUNNEL_TOKEN!"
      powershell -NoProfile -Command "$p = Start-Process -FilePath '!CLOUDFLARED!' -ArgumentList @('tunnel','run') -WindowStyle Minimized -PassThru; Set-Content -Path '!PID_DIR!\tunnel.pid' -Value $p.Id"
      set "TUNNEL_TOKEN="
    ) else (
      echo [CANH BAO] Khong co tunnel config lan token: chi chay noi bo.
    )
  )
) else (
  echo [i] cloudflared da chay san.
)

REM --- Doi den khi metadata tra 200 qua domain that (chi oauth/both) ---
echo.
set "AUTH_MODE=oauth"
if defined MCP_AUTH_MODE set "AUTH_MODE=!MCP_AUTH_MODE!"

if /i "!AUTH_MODE!"=="path" (
  echo   [i] MCP_AUTH_MODE=path: khong kiem tra metadata OAuth.
  echo       Mo cua so "MCP Server" de lay URL dang /mcp-token roi dan vao Gemini.
) else (
  echo Dang kiem tra !MCP_PUBLIC_HOST! ...
  set "READY="
  for /l %%I in (1,1,20) do (
    if not defined READY (
      powershell -NoProfile -Command "try { $r = Invoke-WebRequest '!MCP_PUBLIC_HOST!/.well-known/oauth-authorization-server' -UseBasicParsing -TimeoutSec 6; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
      if errorlevel 1 (
        ping -n 2 127.0.0.1 >nul
      ) else (
        set "READY=1"
      )
    )
  )

  echo.
  if defined READY (
    echo   [OK] Da san sang.
    echo.
    echo   Dan vao Gemini:  !MCP_PUBLIC_HOST!/mcp
    echo   De trong 2 o OAuth - Gemini tu dang ky va xac thuc.
  ) else (
    echo   [X] Chua len duoc sau 20 giay.
    echo       - Mo cua so "MCP Server" / "Cloudflare Tunnel" dang thu nho de xem loi.
    echo       - Kiem tra DNS cua !MCP_PUBLIC_HOST! va Bot Fight Mode.
  )
)
echo.
echo   Dung: chay Stop-MCP.bat
echo.
ping -n 9 127.0.0.1 >nul
endlocal

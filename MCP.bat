@echo off
setlocal EnableDelayedExpansion
title Solo-Code-ReadLocal MCP
cd /d "%~dp0"

set "INTERACTIVE=1"
if not "%~1"=="" set "INTERACTIVE=0"

REM --- Nap mcp-server\.env.local (MCP_PORT, DASHBOARD_PORT, ...) ---
set "MCP_PORT=8091"
set "DASHBOARD_PORT=8099"
if exist "%~dp0mcp-server\.env.local" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0mcp-server\.env.local") do (
    set "_k=%%A"
    if not "!_k:~0,1!"=="#" if not "%%B"=="" set "%%A=%%B"
  )
)

REM Có thể gọi trực tiếp: MCP.bat start|stop|dashboard|roots|status|info|inbox|packer
if /i "%~1"=="start" goto do_start
if /i "%~1"=="stop" goto do_stop
if /i "%~1"=="dashboard" goto do_dashboard
if /i "%~1"=="roots" goto do_roots
if /i "%~1"=="status" goto do_status
if /i "%~1"=="info" goto do_info
if /i "%~1"=="inbox" goto do_inbox
if /i "%~1"=="packer" goto do_packer
if /i "%~1"=="clean-clients" goto do_clean_clients
if /i "%~1"=="enroll" goto do_enroll
goto menu

:menu
cls
call :probe
echo ============================================================
echo   SOLO-CODE-READLOCAL MCP
echo ============================================================
if "!MCP_UP!"=="1" (echo   [x] Dich vu doc ma nguon  :!MCP_PORT!) else (echo   [ ] Dich vu doc ma nguon  :!MCP_PORT!)
if "!DASH_UP!"=="1" (echo   [x] Dashboard             :!DASHBOARD_PORT!) else (echo   [ ] Dashboard             :!DASHBOARD_PORT!)
if "!TUN_UP!"=="1" (echo   [x] Duong truyen Cloudflare) else (echo   [ ] Duong truyen Cloudflare)
echo.
echo   1. Bat ket noi (MCP + tunnel)
echo   2. Tat ket noi
echo   3. Mo Dashboard
echo   4. Quan ly thu muc duoc doc
echo   5. Lam moi trang thai
echo   6. Xem dia chi ket noi + token Dashboard
echo   7. Mo Dashboard - Hop thu viec
echo   8. Mo Dashboard - Gui yeu cau
echo   9. Don client rac (dung MCP tam thoi)
echo   10. Mo cua so lien ket Gemini (10 phut)
echo   0. Thoat
echo.
set "CH="
set /p "CH=Chon [0-10]: "
if "%CH%"=="1" goto do_start
if "%CH%"=="2" goto do_stop
if "%CH%"=="3" goto do_dashboard
if "%CH%"=="4" goto do_roots
if "%CH%"=="5" goto menu
if "%CH%"=="6" goto do_info
if "%CH%"=="7" goto do_inbox
if "%CH%"=="8" goto do_packer
if "%CH%"=="9" goto do_clean_clients
if "%CH%"=="10" goto do_enroll
if "%CH%"=="0" exit /b 0
goto menu

:probe
set "MCP_UP=0"
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":!MCP_PORT! .*LISTENING"') do set "MCP_UP=1"
set "DASH_UP=0"
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":!DASHBOARD_PORT! .*LISTENING"') do set "DASH_UP=1"
set "TUN_UP=0"
tasklist /fi "imagename eq cloudflared.exe" 2>nul | find /i "cloudflared.exe" >nul && set "TUN_UP=1"
exit /b 0

:probe_dash
set "DASH_UP=0"
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":!DASHBOARD_PORT! .*LISTENING"') do set "DASH_UP=1"
exit /b 0

:get_public
set "PUB="
if exist "%~dp0mcp-server\.env.local" (
  for /f "usebackq tokens=1,* delims==" %%A in ("%~dp0mcp-server\.env.local") do (
    if /i "%%A"=="MCP_PUBLIC_HOST" set "PUB=%%B"
  )
)
exit /b 0

:get_token
set "TOK="
if exist "%~dp0runtime_data\dashboard_token" set /p TOK=<"%~dp0runtime_data\dashboard_token"
exit /b 0

:do_status
call :probe
echo Dich vu doc ma nguon : !MCP_UP! (1=dang chay)
echo Dashboard            : !DASH_UP! (1=dang chay)
echo Cloudflare tunnel    : !TUN_UP! (1=dang chay)
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

:do_info
call :get_public
call :get_token
echo.
if defined PUB (echo Dia chi cho Gemini : !PUB!/mcp) else (echo Dia chi cho Gemini : chua cau hinh MCP_PUBLIC_HOST)
if defined TOK (echo Dashboard          : http://127.0.0.1:!DASHBOARD_PORT!/?token=!TOK!) else (echo Dashboard          : chua co token - mo Dashboard.bat mot lan)
echo.
if defined PUB (
  echo !PUB!/mcp | clip
  echo Da copy dia chi Gemini vao clipboard.
)
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

:do_start
call "%~dp0Start-MCP.bat"
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

:do_stop
call "%~dp0Stop-MCP.bat"
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

:do_dashboard
start "MCP Dashboard" "%~dp0Dashboard.bat"
if "!INTERACTIVE!"=="1" (
  echo Da mo Dashboard trong cua so rieng.
  ping -n 3 127.0.0.1 >nul
  goto menu
)
exit /b 0

:do_roots
call "%~dp0Roots.bat"
if "!INTERACTIVE!"=="1" goto menu
exit /b 0

:do_inbox
set "TAB=inbox"
goto open_tab

:do_packer
set "TAB=packer"
goto open_tab

:open_tab
call :probe_dash
if "!DASH_UP!"=="0" (
  start "MCP Dashboard" /min cmd /c ""%~dp0Dashboard.bat" --no-open"
  for /l %%I in (1,1,20) do (
    call :probe_dash
    if "!DASH_UP!"=="1" goto tab_ready
    ping -n 2 127.0.0.1 >nul
  )
)
:tab_ready
call :get_token
if defined TOK (
  start "" "http://127.0.0.1:!DASHBOARD_PORT!/?token=!TOK!&tab=!TAB!"
) else (
  echo Chua co dashboard_token - hay mo Dashboard.bat mot lan.
)
if "!INTERACTIVE!"=="1" (
  echo Da mo tab !TAB! trong trinh duyet.
  ping -n 3 127.0.0.1 >nul
  goto menu
)
exit /b 0

:do_clean_clients
echo Dang dung MCP de don client rac...
call "%~dp0Stop-MCP.bat"
"%~dp0mcp-server\.venv\Scripts\python.exe" "%~dp0mcp-server\manage_auth.py" cleanup --drop-prefix neon-
call "%~dp0Start-MCP.bat"
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

:do_enroll
powershell -NoProfile -Command "$p='%~dp0mcp-server\.oauth_enroll'; $exp=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()+600; Set-Content -Path $p -Value $exp; icacls $p /inheritance:r /grant:r ($env:USERNAME+':F') | Out-Null"
echo Da mo cua so dang ky trong 10 phut.
echo Hay them connector Gemini ngay bay gio; sau do cua so tu dong dong.
if "!INTERACTIVE!"=="1" (
  pause
  goto menu
)
exit /b 0

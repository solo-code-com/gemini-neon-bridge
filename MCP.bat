@echo off
setlocal EnableDelayedExpansion
title Solo-Code-ReadLocal MCP
cd /d "%~dp0"

set "INTERACTIVE=1"
if not "%~1"=="" set "INTERACTIVE=0"

REM Có thể gọi trực tiếp từ shortcut: MCP.bat start|stop|dashboard|roots|status
if /i "%~1"=="start" goto do_start
if /i "%~1"=="stop" goto do_stop
if /i "%~1"=="dashboard" goto do_dashboard
if /i "%~1"=="roots" goto do_roots
if /i "%~1"=="status" goto do_status
goto menu

:menu
cls
call :probe
echo ============================================================
echo   SOLO-CODE-READLOCAL MCP
echo ============================================================
if "!MCP_UP!"=="1" (echo   [x] Dich vu doc ma nguon  :8091) else (echo   [ ] Dich vu doc ma nguon  :8091)
if "!DASH_UP!"=="1" (echo   [x] Dashboard             :8099) else (echo   [ ] Dashboard             :8099)
if "!TUN_UP!"=="1" (echo   [x] Duong truyen Cloudflare) else (echo   [ ] Duong truyen Cloudflare)
echo.
echo   1. Bat ket noi (MCP + tunnel)
echo   2. Tat ket noi
echo   3. Mo Dashboard
echo   4. Quan ly thu muc duoc doc
echo   5. Lam moi trang thai
echo   0. Thoat
echo.
set "CH="
set /p "CH=Chon [0-5]: "
if "%CH%"=="1" goto do_start
if "%CH%"=="2" goto do_stop
if "%CH%"=="3" goto do_dashboard
if "%CH%"=="4" goto do_roots
if "%CH%"=="5" goto menu
if "%CH%"=="0" exit /b 0
goto menu

:probe
set "MCP_UP=0"
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":8091 .*LISTENING"') do set "MCP_UP=1"
set "DASH_UP=0"
for /f "tokens=*" %%L in ('netstat -ano ^| findstr /R /C:":8099 .*LISTENING"') do set "DASH_UP=1"
set "TUN_UP=0"
tasklist /fi "imagename eq cloudflared.exe" 2>nul | find /i "cloudflared.exe" >nul && set "TUN_UP=1"
exit /b 0

:do_status
call :probe
echo Dich vu doc ma nguon : !MCP_UP! (1=dang chay)
echo Dashboard            : !DASH_UP! (1=dang chay)
echo Cloudflare tunnel    : !TUN_UP! (1=dang chay)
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

@echo off
setlocal EnableDelayedExpansion
title Solo-Code-ReadLocal MCP - Stop
cd /d "%~dp0"

set "REPO=%~dp0"
set "PID_DIR=%~dp0runtime_data"

REM Chi dung tien trinh thuoc repo nay:
REM  - uu tien PID ghi luc Start-MCP.bat
REM  - neu khong co PID, khop command line voi duong dan/ten cua repo
REM Khong kill moi cloudflared/python tren may.
echo Dang dung MCP server + tunnel cua repo nay...

powershell -NoProfile -Command "$dir = '!PID_DIR!'; $repo = '!REPO!'; $mcpMatch = $repo + 'mcp-server\readonly_mcp.py'; $targets = @(@{ Name = 'mcp'; File = 'mcp.pid'; Match = $mcpMatch; Proc = 'python.exe' }, @{ Name = 'tunnel'; File = 'tunnel.pid'; Match = 'neon-mcp'; Proc = 'cloudflared.exe' }); foreach ($t in $targets) { $killed = @(); $pidFile = Join-Path $dir $t.File; $candidates = @(); if (Test-Path $pidFile) { $raw = (Get-Content $pidFile -Raw).Trim(); if ($raw) { $candidates += [int]$raw } }; foreach ($p in Get-CimInstance Win32_Process | Where-Object { $_.Name -eq $t.Proc }) { if ($p.CommandLine -and $p.CommandLine.Contains($t.Match)) { $candidates += $p.ProcessId } }; foreach ($procId in ($candidates | Select-Object -Unique)) { if ($procId -gt 0) { $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue; $expected = [IO.Path]::GetFileNameWithoutExtension($t.Proc); if ($proc -and $proc.ProcessName -ieq $expected) { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue; $killed += $procId } } }; if (Test-Path $pidFile) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }; if ($killed.Count -gt 0) { Write-Output ('  ' + $t.Name + ': da dung PID ' + ($killed -join ', ')) } else { Write-Output ('  ' + $t.Name + ': khong thay tien trinh') } }"

echo.
echo Xong.
ping -n 4 127.0.0.1 >nul
endlocal

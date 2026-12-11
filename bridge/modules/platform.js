/**
 * Lớp mỏng che các khác biệt hệ điều hành.
 *
 * Trước đây Windows bị hard-code ở 3 nơi (tìm Chrome, copy clipboard, kill Chrome
 * theo profile) nên bridge không chạy được trên macOS/Linux. Mọi hàm ở đây nhận
 * `platform`/`env` qua tham số (mặc định là môi trường thật) để test được bằng
 * node:test mà không cần đúng hệ điều hành đó.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/** Danh sách đường dẫn Chrome/Edge có thể có, theo thứ tự ưu tiên. */
function chromeCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    return [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    const home = env.HOME || '';
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      home ? path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome') : null,
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ].filter(Boolean);
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge'
  ];
}

/** Tìm Chrome thật trên đĩa; trả về null nếu không có. */
function findChromeExecutable(platform = process.platform, env = process.env, exists = fs.existsSync) {
  return chromeCandidates(platform, env).find((p) => {
    try { return exists(p); } catch (_) { return false; }
  }) || null;
}

/**
 * Lệnh copy text vào clipboard, hoặc null nếu hệ điều hành không có công cụ phù hợp.
 * Windows dùng PowerShell (có sẵn), macOS dùng pbcopy, Linux dùng wl-copy/xclip.
 */
function clipboardCommand(text, platform = process.platform) {
  if (platform === 'win32') {
    // PowerShell single-quoted string: nhân đôi dấu nháy đơn.
    const escaped = String(text).replace(/'/g, "''");
    return {
      command: 'powershell',
      args: ['-NoProfile', '-Command', `Set-Clipboard -Value '${escaped}'`]
    };
  }
  if (platform === 'darwin') {
    return { command: 'pbcopy', args: [] };
  }
  if (platform === 'linux') {
    return { command: 'wl-copy', args: [] };
  }
  return null;
}

/** Copy text, bỏ qua lỗi (thiếu công cụ / không có display). Trả về true nếu đã chạy lệnh. */
function copyToClipboard(text, platform = process.platform) {
  const spec = clipboardCommand(text, platform);
  if (!spec) return false;
  try {
    execSync(`"${spec.command}" ${spec.args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ')}`, {
      input: platform === 'win32' ? undefined : text,
      stdio: ['pipe', 'ignore', 'ignore']
    });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Lệnh "liệt kê tiến trình Chrome đang mở đúng profileDir", luôn in ra SỐ NGUYÊN.
 * Dùng để tránh xoá lock của một profile Chrome còn sống.
 */
function profileProcessCountCommand(profileDir, platform = process.platform) {
  if (platform === 'win32') {
    const escaped = String(profileDir).replace(/\\/g, '\\\\').replace(/'/g, "''");
    return `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"Name = 'chrome.exe'\\" | Where-Object { $_.CommandLine -like '*${escaped}*' -and $_.CommandLine -notmatch '--type=' }).Count"`;
  }
  // pgrep trả mã 1 khi không khớp -> thêm `|| echo 0` để luôn có số.
  const pattern = String(profileDir).replace(/'/g, `'\\''`);
  return `sh -c "pgrep -f -- '${pattern}' | wc -l | tr -d ' ' || echo 0"`;
}

/** Lệnh kill các tiến trình Chrome của đúng profileDir (không đụng profile khác). */
function profileKillCommand(profileDir, platform = process.platform) {
  if (platform === 'win32') {
    const escaped = String(profileDir).replace(/\\/g, '\\\\').replace(/'/g, "''");
    return `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name = 'chrome.exe'\\" | Where-Object { $_.CommandLine -like '*${escaped}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`;
  }
  const pattern = String(profileDir).replace(/'/g, `'\\''`);
  return `pkill -f -- '${pattern}'`;
}

module.exports = {
  chromeCandidates,
  findChromeExecutable,
  clipboardCommand,
  copyToClipboard,
  profileProcessCountCommand,
  profileKillCommand
};

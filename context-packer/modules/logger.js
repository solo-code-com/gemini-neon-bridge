/**
 * Structured logging cho context-packer: JSONL ghi xuống đĩa + mirror ra console.
 *
 * Mục tiêu: khi một lệnh `pack`/`record`/`ledger` gặp lỗi (ghi file, ledger hỏng,
 * quyền thư mục) thì có dấu vết đọc được bằng máy thay vì chỉ có chữ trên
 * terminal đã cuộn mất. Console được giữ nguyên định dạng cũ nên không đổi UX.
 *
 * Biến môi trường:
 *   NEON_LOG_LEVEL   debug | info (mặc định) | warn | error | silent
 *   NEON_LOG_CONSOLE 0 để chỉ ghi file
 *   NEON_LOG_FILE    0 để chỉ in ra console
 *   NEON_LOG_KEEP_DAYS  số ngày giữ file (mặc định 14)
 */
const fs = require('fs');
const path = require('path');
const { DATA_ROOT } = require('./paths');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const FILE_PREFIX = 'packer-';
const FILE_SUFFIX = '.jsonl';

const config = {
  dir: path.join(DATA_ROOT, 'logs'),
  level: LEVELS[String(process.env.NEON_LOG_LEVEL || '').toLowerCase()] || LEVELS.info,
  console: process.env.NEON_LOG_CONSOLE !== '0',
  file: process.env.NEON_LOG_FILE !== '0',
  keepDays: Number.parseInt(process.env.NEON_LOG_KEEP_DAYS || '14', 10) || 14,
  pruned: false
};

/** Dùng trong test hoặc khi nhúng bridge vào chương trình khác. */
function configure(overrides = {}) {
  if (overrides.dir) config.dir = overrides.dir;
  if (overrides.level !== undefined) {
    const lv = typeof overrides.level === 'number' ? overrides.level : LEVELS[String(overrides.level).toLowerCase()];
    if (lv !== undefined) config.level = lv;
  }
  if (overrides.console !== undefined) config.console = Boolean(overrides.console);
  if (overrides.file !== undefined) config.file = Boolean(overrides.file);
  if (overrides.keepDays !== undefined) config.keepDays = Number(overrides.keepDays);
  if (overrides.resetPrune) config.pruned = false;
  return { ...config };
}

function isEnabled(level) {
  return LEVELS[level] >= config.level;
}

const SECRET_KEY_RE = /(token|secret|password|passwd|nonce|api[-_]?key|authorization|cookie)/i;

/** Che các trường nhạy cảm trước khi ghi đĩa. Không log nonce/token là nguyên tắc. */
function sanitize(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) && typeof v === 'string' ? '***' : sanitize(v, depth + 1);
    }
    return out;
  }
  return value;
}

function dayFile(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return path.join(config.dir, `${FILE_PREFIX}${yyyy}-${mm}-${dd}${FILE_SUFFIX}`);
}

function pruneOldFiles(now = Date.now()) {
  if (config.pruned || !config.keepDays || config.keepDays <= 0) return;
  config.pruned = true;
  const cutoff = now - config.keepDays * 24 * 60 * 60 * 1000;
  try {
    for (const name of fs.readdirSync(config.dir)) {
      if (!name.startsWith(FILE_PREFIX) || !name.endsWith(FILE_SUFFIX)) continue;
      const full = path.join(config.dir, name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
      } catch (_) {}
    }
  } catch (_) {}
}

function writeRecord(record) {
  if (!config.file) return;
  try {
    fs.mkdirSync(config.dir, { recursive: true });
    pruneOldFiles();
    fs.appendFileSync(dayFile(), JSON.stringify(record) + '\n', 'utf8');
  } catch (_) {
    // Logging không bao giờ được làm sập bridge.
  }
}

function mirror(level, message) {
  if (!config.console) return;
  const line = String(message);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function emit(level, message, fields) {
  if (!isEnabled(level)) return;
  const record = { ts: new Date().toISOString(), level, msg: String(message), pid: process.pid };
  if (fields && Object.keys(fields).length > 0) record.data = sanitize(fields);
  writeRecord(record);
  mirror(level, message);
}

/**
 * Sự kiện có cấu trúc: ghi vào file, KHÔNG in ra console (tránh trùng lặp với
 * các dòng tiến trình vốn đã hiển thị). Bật NEON_LOG_EVENTS=1 để xem trên terminal.
 */
function event(name, fields) {
  if (!isEnabled('info')) return;
  const record = { ts: new Date().toISOString(), level: 'info', event: String(name), pid: process.pid };
  if (fields && Object.keys(fields).length > 0) record.data = sanitize(fields);
  writeRecord(record);
  if (process.env.NEON_LOG_EVENTS === '1' && config.console) {
    console.log(`[event] ${name} ${JSON.stringify(record.data || {})}`);
  }
}

module.exports = {
  LEVELS,
  configure,
  debug: (message, fields) => emit('debug', message, fields),
  info: (message, fields) => emit('info', message, fields),
  warn: (message, fields) => emit('warn', message, fields),
  error: (message, fields) => emit('error', message, fields),
  event,
  sanitize,
  dayFile,
  // Chỉ dùng cho test.
  _config: config
};

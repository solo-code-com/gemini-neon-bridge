/**
 * Cấu hình dùng chung cho context-packer.
 *
 * Tách ra để PromptPacker và LivingLedgerEngine không mỗi bên tự đọc
 * MCP_MENTION / tự tính slug — hai bản sao dễ lệch nhau khi sửa.
 */
const path = require('path');
const crypto = require('crypto');

// Tên connector đọc mã nguồn trong Gemini Web. Đổi bằng MCP_MENTION.
const MENTION = (process.env.MCP_MENTION || '@Solo-Code-ReadLocal').trim();

/**
 * Slug ổn định cho một thư mục dự án: "<tên>_<sha1 8 ký tự>".
 * Dùng chung cho turns file và ledger file để cùng dự án -> cùng định danh.
 */
function makeProjectSlug(projectDir) {
  const abs = path.resolve(projectDir || process.cwd());
  const base = (path.basename(abs) || 'root')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 24);
  const hash = crypto.createHash('sha1').update(abs.toLowerCase()).digest('hex').slice(0, 8);
  return `${base}_${hash}`;
}

module.exports = { MENTION, makeProjectSlug };

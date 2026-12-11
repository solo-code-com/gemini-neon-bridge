/**
 * Nhận diện dự án đang dùng Solo-Code Harness qua `.harness.lock`.
 *
 * Parser TOML tối giản, không cài thư viện: chỉ đọc section `[harness]`,
 * `[boundaries]`, `[shared_files]` và các key mà dashboard cần.
 */
const fs = require('fs');
const path = require('path');

const TIERS = new Set(['public', 'personal', 'client']);

function stripComment(line) {
  let inString = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') inString = !inString;
    if (ch === '#' && !inString) return line.slice(0, i);
  }
  return line;
}

function parseQuoted(value) {
  const match = /"((?:[^"\\]|\\.)*)"/.exec(value);
  return match ? match[1].replace(/\\"/g, '"') : '';
}

function parseArray(value) {
  return [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"'));
}

function parseLock(text) {
  const sections = {};
  let current = '';
  const lines = String(text || '').split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;

    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (header) {
      current = header[1];
      sections[current] = sections[current] || {};
      continue;
    }

    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv || !current) continue;
    const key = kv[1];
    let raw = kv[2].trim();

    if (raw.startsWith('[') && !raw.endsWith(']')) {
      while (i + 1 < lines.length && !raw.trimEnd().endsWith(']')) {
        i += 1;
        raw += ` ${stripComment(lines[i]).trim()}`;
      }
    }

    sections[current][key] = raw.startsWith('[') ? parseArray(raw) : parseQuoted(raw);
  }

  return sections;
}

function asArray(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

function detectHarness(projectDir) {
  const abs = path.resolve(projectDir || process.cwd());
  const lockPath = path.join(abs, '.harness.lock');

  let raw;
  try {
    if (!fs.statSync(lockPath).isFile()) return null;
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (_) {
    return null;
  }

  const sections = parseLock(raw);
  const harness = sections.harness || {};
  const boundaries = sections.boundaries || {};
  const shared = sections.shared_files || {};

  let tier = 'client';
  try {
    const value = fs.readFileSync(path.join(abs, '.harness-tier'), 'utf8').trim().toLowerCase();
    if (TIERS.has(value)) tier = value;
  } catch (_) { /* thiếu hoặc không đọc được: client */ }

  let hasAgentsMd = false;
  try {
    hasAgentsMd = fs.statSync(path.join(abs, 'AGENTS.md')).isFile();
  } catch (_) { hasAgentsMd = false; }

  const handoffCandidate = path.join(abs, '.gemini', 'antigravity', 'handoff', 'inbox');
  let handoffInboxDir = null;
  try {
    if (fs.statSync(handoffCandidate).isDirectory()) handoffInboxDir = handoffCandidate;
  } catch (_) { handoffInboxDir = null; }

  return {
    detected: true,
    lockPath,
    version: String(harness.version || ''),
    mode: String(harness.mode || ''),
    tier,
    dirs: asArray(boundaries.dirs),
    sharedDirs: asArray(boundaries.shared_dirs),
    sharedFilesCount: asArray(shared.paths).length,
    hasAgentsMd,
    handoffInboxDir
  };
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatHarnessXml(info) {
  if (!info) return '';
  const rule =
    'Dự án dùng Solo-Code Harness. Không sửa file trong BOUNDARY_DIRS hoặc ' +
    '[shared_files] của .harness.lock để vá lỗi nghiệp vụ. Khi đề xuất kế hoạch/đề bài, ' +
    'luôn ghi rõ danh sách file được phép sửa (Scope Fence).';

  return [
    `<HARNESS_CONTEXT mode="${xmlEscape(info.mode)}" tier="${xmlEscape(info.tier)}" version="${xmlEscape(info.version)}">`,
    `  <BOUNDARY_DIRS>${xmlEscape(info.dirs.join(', '))}</BOUNDARY_DIRS>`,
    `  <SHARED_DIRS shared_files_count="${xmlEscape(info.sharedFilesCount)}">${xmlEscape(info.sharedDirs.join(', '))}</SHARED_DIRS>`,
    `  <RULE>${xmlEscape(rule)}</RULE>`,
    '</HARNESS_CONTEXT>'
  ].join('\n');
}

module.exports = { detectHarness, formatHarnessXml, parseLock };

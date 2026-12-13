'use strict';

const { sanitizeForLog } = require('./storage.js');

const MAX_LOG_ENTRIES = 60;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatClock(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function redactInlineSecrets(text) {
  return String(text ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/((?:access_token|refresh_token|client_id|client_secret|api_key|code_verifier|code)\s*[=:]\s*)[^\s&"',}]+/gi, '$1[REDACTED]');
}

/**
 * Zero-Leak 진단 로그 및 오류 코드 포매터
 * - 모든 로그/오류 메시지는 민감 키/토큰 마스킹 후 보관합니다.
 */
function createDiagnostics({ now = () => Date.now(), maxEntries = MAX_LOG_ENTRIES } = {}) {
  const entries = [];

  function record(level, { code = 'INFO', status = 0, source = 'core', message = '', detail = null } = {}) {
    const ts = now();
    const entry = {
      ts,
      time: formatClock(ts),
      level: String(level || 'INFO').toUpperCase(),
      code: String(code || 'INFO'),
      status: typeof status === 'number' ? status : 0,
      source: String(source || 'core'),
      message: redactInlineSecrets(message),
      detail: detail !== null && detail !== undefined ? sanitizeForLog(detail) : null
    };
    entries.push(entry);
    if (entries.length > maxEntries) {
      entries.splice(0, entries.length - maxEntries);
    }
    return entry;
  }

  function recordError(source, err, fallbackCode = 'ERROR') {
    const code = (err && err.code) || fallbackCode;
    const status = err && typeof err.status === 'number' ? err.status : 0;
    const msg = (err && err.message) || String(err || '알 수 없는 오류');
    return record('ERROR', {
      code,
      status,
      source,
      message: msg
    });
  }

  function formatErrorForUser(err, fallbackMsg = '작업을 완료하지 못했습니다.') {
    const code = (err && err.code) || 'UNKNOWN_ERROR';
    const status = err && typeof err.status === 'number' && err.status > 0 ? err.status : 0;
    const tag = status ? `[${code} / HTTP ${status}]` : `[${code}]`;
    const msg = redactInlineSecrets((err && err.message) || fallbackMsg);
    return `${tag} ${msg}`;
  }

  function getEntries() {
    return entries.slice();
  }

  function clear() {
    entries.length = 0;
  }

  function formatReportText({ version = '', hostLabel = '' } = {}) {
    const header = [
      `=== RisuPotify 진단 로그 ===`,
      `버전: v${version || 'unknown'} | 호스트: ${hostLabel || 'unknown'} | 기록 수: ${entries.length}건`,
      `※ 토큰·API 키·Client ID는 자동 제외(마스킹)됩니다.`
    ];
    if (entries.length === 0) {
      return [...header, '(아직 기록된 로그가 없습니다.)'].join('\n');
    }
    const lines = entries.map((e) => {
      const httpPart = e.status ? ` HTTP:${e.status}` : '';
      const detailPart =
        e.detail && typeof e.detail === 'object' ? ` | ${JSON.stringify(e.detail)}` : '';
      return `[${e.time}] [${e.level}] [${e.source}:${e.code}${httpPart}] ${e.message}${detailPart}`;
    });
    return [...header, ...lines].join('\n');
  }

  return {
    record,
    recordError,
    formatErrorForUser,
    getEntries,
    clear,
    formatReportText
  };
}

module.exports = {
  createDiagnostics,
  redactInlineSecrets,
  MAX_LOG_ENTRIES
};

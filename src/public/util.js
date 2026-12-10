/* Gluetun Web UI - util.js */
// Constants and shared helpers. Loaded first: every other script uses them.

const MAX_HISTORY = 30;
const VALID_STATES = new Set(['connected', 'paused', 'disconnected', 'unknown']);
const LATENCY_GOOD_MS = 150;
const LATENCY_WARN_MS = 400;

// ---- Utility ----

function $(id) { return document.getElementById(id); }
function setEl(id, val) { const el = $(id); if (el) el.textContent = val ?? '–'; }
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg, type = 'info', duration = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast ${type}`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = 'toast hidden'; }, duration);
}

function isIPv6(ip) {
  return ip && ip.includes(':');
}

function ipTypeLabel(ip) {
  return isIPv6(ip) ? 'IPv6' : 'IPv4';
}

function formatBytes(b) {
  if (b < 1) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(b) / Math.log(1024));
  return `${(b / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

function formatMbps(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec === 0) return '–';
  return ((bytesPerSec * 8) / 1000000).toFixed(1) + ' Mbps';
}

// Axis tick step: round raw up to the next 1/2/5×10^n value. Both charts pick their
// gridline spacing from it. Inclusive mode (latency) rounds up at exact 1/2/5 boundaries.
// Exclusive mode (speed test) uses midpoint thresholds 1.5/3/7, as the original grid did,
// so its top gridline sits above the peak.
function niceStep(raw, inclusive = true) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / pow;
  const step = inclusive
    ? (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10)
    : (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10);
  return step * pow;
}
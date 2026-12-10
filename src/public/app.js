/* Gluetun Web UI - app.js */
// Bootstrap: shared state, auth UI, polling-interval restore, theme, bindings and init.
// Loaded last so every helper it calls already exists.

const STORAGE_INTERVAL_KEY = 'gluetun-poll-interval';

let instances    = [];   // [{ id, name }] from /api/instances
let isPolling    = false;
let refreshTimer = null;
let latencyChartEnabled = false;
let latencyChartRenderer = 'svg';
let authorized   = true; // false once the session expires / user logs out
let authEnabled  = false; // server tells us whether login is configured

// ---- Authentication UI ----

function stopPolling() {
  authorized = false;
  clearTimeout(refreshTimer);
  isPolling = false;
}

function showLogin() {
  stopPolling();
  $('login-view').classList.remove('hidden');
  $('logout-btn').classList.add('hidden');
  $('app-main').classList.add('hidden');
}

function showDashboard() {
  authorized = true;
  $('login-view').classList.add('hidden');
  $('logout-btn').classList.toggle('hidden', !authEnabled);
  $('app-main').classList.remove('hidden');
}

function showLoginError(message) {
  const errEl = $('login-error');
  errEl.textContent = message;
  errEl.classList.remove('hidden');
}

// ---- Polling interval ----

function saveInterval() {
    const select = $('refresh-interval');
    const value = parseInt(select.value, 10);
    if (!isNaN(value)) {
        try { localStorage.setItem(STORAGE_INTERVAL_KEY, value); } catch (_) {}
    }
}

// Restore saved polling interval
let savedInterval = null;
try { savedInterval = localStorage.getItem(STORAGE_INTERVAL_KEY); } catch (_) {}
let intervalValue = null;
if (savedInterval !== null) {
    const parsed = parseInt(savedInterval, 10);
    if (!isNaN(parsed) && [0, 5000, 10000, 30000, 60000].includes(parsed)) {
        intervalValue = parsed;
    }
}
// If no valid saved value, try the meta tag for default from environment
if (intervalValue === null) {
    const meta = document.getElementById('default-poll-interval');
    if (meta && meta.content) {
        const metaValue = parseInt(meta.content, 10);
        if (!isNaN(metaValue) && [0, 5000, 10000, 30000, 60000].includes(metaValue)) {
            intervalValue = metaValue;
        }
    }
}
// Apply the value if found
if (intervalValue !== null) {
    $('refresh-interval').value = intervalValue;
}

// ---- Theme ----

const THEMES = ['dark', 'light', 'auto'];
const THEME_ICONS = { dark: '☾', light: '☀', auto: '◉' };
let currentTheme = 'dark';

function applyTheme(theme) {
  currentTheme = theme;
  if (theme === 'auto') {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  const btn = $('theme-toggle');
  if (btn) {
    btn.textContent = THEME_ICONS[theme];
    const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    btn.title = `Switch to ${next} theme`;
    btn.setAttribute('aria-label', `Theme: ${theme}. Click to cycle.`);
  }
  // Plotly colors are resolved at render time, so redraw existing bars for the new palette.
  if (latencyChartEnabled && latencyChartRenderer === 'plotly') {
    instances.forEach(inst => renderLatencyChartFor(inst.id));
  }
}

function cycleTheme() {
  const idx = THEMES.indexOf(currentTheme);
  const next = THEMES[(idx + 1) % THEMES.length];
  try { localStorage.setItem('gluetun_theme', next); } catch (_) {}
  applyTheme(next);
}

const mq = window.matchMedia('(prefers-color-scheme: dark)');
const onSchemeChange = () => { if (currentTheme === 'auto') applyTheme('auto'); };
if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
else mq.addListener(onSchemeChange);

// ---- Init ----

$('refresh-btn').addEventListener('click', () => {
    clearTimeout(refreshTimer);
    pollAll().then(() => scheduleNextPoll());
});
$('refresh-interval').addEventListener('change', () => {
    saveInterval();
    applyAutoRefresh();
});
$('edit-toggle').addEventListener('click', toggleEditMode);
$('theme-toggle').addEventListener('click', cycleTheme);

// Load saved theme
let savedTheme = 'dark';
try { savedTheme = localStorage.getItem('gluetun_theme') || 'dark'; } catch (_) {}
applyTheme(THEMES.includes(savedTheme) ? savedTheme : 'dark');

// ---- Auth actions ----

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').classList.add('hidden');
  const username = $('login-username').value;
  const password = $('login-password').value;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      $('login-username').value = '';
      $('login-password').value = '';
      await initDashboard();
    } else {
      showLoginError(data.error ?? 'Invalid username or password');
      $('login-password').value = '';
    }
  } catch (err) {
    showLoginError(`Login failed: ${err.message}`);
  }
});

$('logout-btn').addEventListener('click', async () => {
  try { await fetch('/api/logout', { method: 'POST' }); } catch (_) {}
  // Auth may be disabled server-side – in that case /api/auth still reports authenticated,
  // so return to the dashboard instead of stranding the user at a login screen.
  try {
    const res = await fetch('/api/auth');
    if (res.ok) {
      const data = await res.json();
      authEnabled = data.authEnabled === true;
      if (data.authenticated) { await initDashboard(); return; }
    }
  } catch (_) {}
  showLogin();
});

// ---- Init ----

async function initDashboard() {
  showDashboard();
  try {
    const cfgRes = await fetch('/api/config');
    if (cfgRes.ok) {
      const cfg = await cfgRes.json();
      latencyChartEnabled = cfg.latencyChart === true;
      latencyChartRenderer = cfg.latencyChartRenderer === 'plotly' ? 'plotly' : 'svg';
    }
  } catch (_) {}
  try {
    const res = await fetch('/api/instances');
    if (res.status === 401) { showLogin(); showLoginError('Session expired, please sign in again.'); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    instances = Array.isArray(data) ? data : [{ id: '1', name: 'Gluetun' }];
  } catch (_) {
    instances = [{ id: '1', name: 'Gluetun' }];
  }
  if (latencyChartEnabled) {
    instances.forEach(inst => {
      const hist = loadLatencyFor(inst.id);
      if (hist.length > 0) latencyHistory.set(inst.id, hist);
    });
  }
  if (latencyChartEnabled && latencyChartRenderer === 'plotly') {
    loadPlotly(() => {
      instances.forEach(inst => renderLatencyChartFor(inst.id));
    });
  }
  renderAllDashboards();
  await pollAll();
  initSpeedtest();
  scheduleNextPoll();
}

(async () => {
  try {
    const res = await fetch('/api/auth');
    if (res.ok) {
      const data = await res.json();
      authEnabled = data.authEnabled === true;
      if (data.authenticated) {
        await initDashboard();
        return;
      }
    }
  } catch (_) {}
  showLogin();
})();

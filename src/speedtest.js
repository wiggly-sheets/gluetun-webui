const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const MAX_HISTORY = 20;
const SPEEDTEST_BIN = process.env.SPEEDTEST_BIN || '/usr/local/bin/speedtest';
const HISTORY_FILE = process.env.SPEEDTEST_HISTORY_FILE
  || path.join(fs.existsSync('/data') ? '/data' : path.join(__dirname, '..'), 'speedtest-history.json');

function parseSpeedtestOutput(stdout) {
  let result;
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'result') result = obj;
    } catch (_) {}
  }
  if (!result) throw new Error('No result received from speedtest');
  return result;
}

// Best-effort: a missing or malformed history file starts empty.
function loadHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('history file is not an array');
    const valid = parsed.filter(e =>
      e && typeof e.timestamp === 'string' && typeof e.download === 'number' && typeof e.upload === 'number' && typeof e.ping === 'number'
    );
    return valid.slice(-MAX_HISTORY);
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`[speedtest] failed to load history: ${err.message}`);
    return [];
  }
}

function saveHistory(history) {
  try {
    fs.writeFileSync(`${HISTORY_FILE}.tmp`, JSON.stringify(history));
    fs.renameSync(`${HISTORY_FILE}.tmp`, HISTORY_FILE);
  } catch (err) {
    console.error('[speedtest] failed to save history:', err.message);
  }
}

// Status is always registered (the UI uses it to hide the feature); the rest only when enabled.
function registerSpeedtestRoutes(app, { enabled, limiter }) {
  app.get('/api/speedtest/status', (req, res) => {
    res.json({ enabled });
  });

  if (!enabled) return;

  const history = loadHistory();
  let running = false;

  app.post('/api/speedtest', limiter, async (req, res) => {
    if (running) return res.status(409).json({ ok: false, error: 'Speed test already in progress' });
    running = true;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const { stdout } = await execFileAsync(SPEEDTEST_BIN, ['--accept-license', '--accept-gdpr', '-f', 'json', '-P', '8'], {
            timeout: 60000,
            maxBuffer: 1024 * 1024,
          });
          const result = parseSpeedtestOutput(stdout);
          const entry = {
            timestamp: new Date().toISOString(),
            download: result.download.bandwidth,
            upload: result.upload.bandwidth,
            ping: result.ping.latency,
            server: result.server.name,
            isp: result.isp,
          };
          history.push(entry);
          if (history.length > MAX_HISTORY) history.shift();
          saveHistory(history);
          return res.json({ ok: true, ...entry });
        } catch (err) {
          console.error(`[speedtest] attempt ${attempt + 1}:`, err.message);
          if (err.killed || res.destroyed) break;
          if (attempt === 0) await new Promise(r => setTimeout(r, 2000));
        }
      }
      if (!res.destroyed && !res.headersSent) {
        res.status(500).json({ ok: false, error: 'Speed test failed' });
      }
    } finally {
      running = false;
    }
  });

  app.get('/api/speedtest/history', (req, res) => {
    res.json({ ok: true, results: history });
  });
}

module.exports = { parseSpeedtestOutput, registerSpeedtestRoutes };

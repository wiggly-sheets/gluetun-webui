/* Gluetun Web UI - charts.js */
// Status history, latency history, and the SVG/Plotly latency renderers.

const latencyHistory = new Map(); // id -> number[] (ms, newest last)

// Plotly color vars – resolved at render time so a theme switch picks up the new palette.
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function plotlyColorMap() {
  return {
    'var(--green)': cssVar('--green'),
    'var(--yellow)': cssVar('--yellow'),
    'var(--red)': cssVar('--red'),
    'var(--muted)': cssVar('--muted')
  };
}

// ---- Per-instance session history ----

function sessionKey(id) { return `gluetun_history_${id}`; }

function loadHistoryFor(id) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(sessionKey(id)));
    return Array.isArray(raw) ? raw.filter(s => VALID_STATES.has(s)) : [];
  } catch (_) { return []; }
}

function pushHistoryFor(id, state) {
  const hist = loadHistoryFor(id);
  hist.push(state);
  if (hist.length > MAX_HISTORY) hist.shift();
  try { sessionStorage.setItem(sessionKey(id), JSON.stringify(hist)); } catch (_) {}
}

function renderHistoryFor(id) {
  const track = document.getElementById(`i${id}-history-track`);
  if (!track) return;
  const hist = loadHistoryFor(id);
  track.innerHTML = '';
  hist.forEach((s, i) => {
    const tick = document.createElement('div');
    tick.className = `history-tick ${s}`;
    tick.title = `Poll #${i + 1}: ${s}`;
    track.appendChild(tick);
  });
}

// ---- Per-instance latency history ----

function pushLatencyFor(id, ms) {
  const hist = latencyHistory.get(id) || [];
  hist.push(ms);
  if (hist.length > MAX_HISTORY) hist.shift();
  latencyHistory.set(id, hist);
  try { localStorage.setItem(`gluetun_latency_${id}`, JSON.stringify(hist)); } catch (_) {}
}

function loadLatencyFor(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(`gluetun_latency_${id}`));
    return Array.isArray(raw) ? raw.slice(0, MAX_HISTORY) : [];
  } catch (_) { return []; }
}

function latencyColor(ms) {
  if (ms === null || ms === undefined) return 'var(--muted)';
  if (ms < LATENCY_GOOD_MS)  return 'var(--green)';
  if (ms < LATENCY_WARN_MS)  return 'var(--yellow)';
  return 'var(--red)';
}

// Scale to the observed peak (with headroom) instead of a fixed 0-800ms axis, so low
// latencies still show their variation.
function latencyAxisMax(hist) {
  const values = hist.filter(Number.isFinite);
  if (values.length === 0) return 100;
  const padded = Math.max(...values) * 1.15;
  const step = padded <= 10 ? 1 : padded <= 50 ? 5 : padded <= 200 ? 25 : padded <= 1000 ? 50 : 250;
  return Math.max(1, Math.ceil(padded / step) * step);
}

// Three labels, picked from the same axis maximum as the plotted scale: 0, a rounded
// midpoint and the top. The midpoint keeps the labels useful as the peak moves.
function latencyTicks(axisMax) {
  const raw = axisMax / 2;
  // Same 1/2/5×10^n picker as the speed-test grid, clamped to 1ms so a tiny peak does
  // not produce sub-millisecond labels.
  const step = Math.max(1, niceStep(raw));
  let mid = Math.round(raw / step) * step;
  // The rounded step can land exactly on the top (for example 0/50/50); fall back to a
  // plain halfway label so every scale with room for three ticks gets three labels.
  if (mid <= 0 || mid >= axisMax) mid = Math.round(axisMax / 2);
  const ticks = [0];
  if (mid > 0 && mid < axisMax) ticks.push(mid);
  ticks.push(axisMax);
  return ticks;
}

function renderSvgChartFor(container, hist) {
  const W = container.clientWidth || 600;
  const H = 64;
  const PAD_TOP = 6;
  const PAD_BOTTOM = 6;
  const LEFT = 38;
  const RIGHT = 4;
  const axisMax = latencyAxisMax(hist);
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const plotW = W - LEFT - RIGHT;
  const xAt = i => hist.length === 1 ? LEFT + plotW / 2 : LEFT + (i / (hist.length - 1)) * plotW;
  const yAt = ms => PAD_TOP + plotH - (Math.max(0, Math.min(ms, axisMax)) / axisMax) * plotH;

  // Split the line at failed polls so a null does not draw a false dip to zero.
  const segments = [];
  let segment = [];
  hist.forEach((ms, i) => {
    if (Number.isFinite(ms)) {
      segment.push(`${xAt(i).toFixed(1)},${yAt(ms).toFixed(1)}`);
    } else if (segment.length) {
      segments.push(segment);
      segment = [];
    }
  });
  if (segment.length) segments.push(segment);

  const lines = segments.filter(seg => seg.length > 1).map(seg =>
    `<polyline points="${seg.join(' ')}" fill="none" stroke="${cssVar('--muted')}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />`
  ).join('');
  const dots = hist.map((ms, i) => Number.isFinite(ms)
    ? `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(ms).toFixed(1)}" r="2.5" fill="${latencyColor(ms)}"><title>${ms}ms</title></circle>`
    : ''
  ).join('');

  const grid = latencyTicks(axisMax).map(ms => {
    const y = yAt(ms).toFixed(1);
    return `<line x1="${LEFT}" x2="${W - RIGHT}" y1="${y}" y2="${y}" stroke="${cssVar('--border')}" stroke-width="1" />` +
      `<text x="${LEFT - 4}" y="${y}" text-anchor="end" dominant-baseline="middle" font-size="9" fill="${cssVar('--muted')}">${ms}ms</text>`;
  }).join('');

  container.innerHTML = `<svg width="${W}" height="${H}" style="display:block">${grid}${lines}${dots}</svg>`;
}

function loadPlotly(onLoad) {
  const s = document.createElement('script');
  s.src = '/vendor/plotly/plotly-basic.min.js';
  s.onload = onLoad;
  document.head.appendChild(s);
}

// Containers already handed to Plotly. The lazy-load transition may leave the SVG chart
// in the container; Plotly inserts (not replaces) its plot div, so the first render must clear.
const plotlyRendered = new WeakSet();

function renderPlotlyChartFor(container, hist) {
  if (!plotlyRendered.has(container)) {
    container.innerHTML = '';
    plotlyRendered.add(container);
  }
  const x = hist.map((_, i) => i);
  const y = hist.map(ms => Number.isFinite(ms) ? ms : null);
  const customdata = hist.map(ms => ms === null ? '–' : ms + 'ms');
  const colors = plotlyColorMap();
  const markerColor = hist.map(ms => {
    const c = latencyColor(ms);
    return colors[c] || '#64748b';
  });
  const data = [{
    x: x,
    y: y,
    customdata: customdata,
    mode: 'lines+markers',
    line: { color: colors['var(--muted)'] || '#64748b', width: 1.5 },
    marker: { color: markerColor, size: 4 },
    connectgaps: false,
    hovertemplate: '%{customdata}<extra></extra>',
    type: 'scatter'
  }];
  const axisMax = latencyAxisMax(hist);
  const ticks = latencyTicks(axisMax);
  const layout = {
    height: 64,
    margin: { t: 4, r: 4, b: 4, l: 38 },
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    font: { color: cssVar('--muted') || '#64748b', size: 10 },
    xaxis: { showgrid: false, zeroline: false, showticklabels: false },
    yaxis: {
      range: [0, axisMax],
      tickmode: 'array',
      tickvals: ticks,
      ticktext: ticks.map(ms => `${ms}ms`),
      tickfont: { size: 9 },
      showgrid: true,
      gridcolor: 'rgba(100,116,139,0.15)',
      zeroline: false
    }
  };
  const config = { displayModeBar: false, responsive: true };
  Plotly.react(container, data, layout, config);
}

function renderLatencyChartFor(id) {
  const container = document.getElementById(`i${id}-latency-chart`);
  if (!container) return;
  const hist = latencyHistory.get(id) || [];
  if (hist.length === 0) {
    container.innerHTML = '';
    return;
  }

  if (latencyChartRenderer === 'plotly' && window.Plotly && window.Plotly.react) {
    renderPlotlyChartFor(container, hist);
  } else {
    renderSvgChartFor(container, hist);
  }

  const latest = hist[hist.length - 1];
  const statEl = document.getElementById(`i${id}-latency-stat`);
  if (statEl) {
    statEl.textContent = latest === null ? '–' : `${latest}ms`;
    statEl.style.color = latencyColor(latest);
  }
}
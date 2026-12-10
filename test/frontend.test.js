const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the classic scripts into one shared context, in index.html order
// (util.js before charts.js), like a browser classic-script sequence.
// Top-level code in both files only declares constants/functions, so no
// document stub is needed; latencyTicks/niceStep never touch the DOM.
const ctx = vm.createContext({});
for (const file of ['util.js', 'charts.js']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', file), 'utf8');
  vm.runInContext(src, ctx, { filename: file });
}
const niceStep = vm.runInContext('niceStep', ctx);
const latencyTicks = vm.runInContext('latencyTicks', ctx);

test('latencyTicks matches HEAD algorithm for representative axis ranges', () => {
  // Expected arrays computed from the pre-split HEAD latencyTicks
  // (inclusive 1/2/5 thresholds, step clamped to >= 1).
  assert.deepEqual(latencyTicks(100), [0, 50, 100]);
  assert.deepEqual(latencyTicks(800), [0, 500, 800]);
  assert.deepEqual(latencyTicks(30), [0, 20, 30]);
  assert.deepEqual(latencyTicks(250), [0, 200, 250]);
});

test('speedtest exclusive step: norm 2.4 regression case gives 2x magnitude', () => {
  // HEAD speedtest grid: norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10.
  // The shared-picker regression used plain exclusive 1/2/5 thresholds,
  // which sent norm 2.4 to the 5 step instead of 2.
  assert.equal(niceStep(24, false), 20);
  assert.equal(niceStep(240, false), 200);
});

test('speedtest exclusive step: midpoint boundaries 1.5 / 3 / 7', () => {
  const cases = [
    [14, 10], // norm 1.4 -> 1
    [15, 20], // norm 1.5 -> 2 (boundary is exclusive)
    [29, 20], // norm 2.9 -> 2
    [30, 50], // norm 3   -> 5 (boundary is exclusive)
    [69, 50], // norm 6.9 -> 5
    [70, 100], // norm 7  -> 10 (boundary is exclusive)
  ];
  for (const [raw, expected] of cases) {
    assert.equal(niceStep(raw, false), expected, `niceStep(${raw}, false)`);
  }
});

// layout.js top level reads only CARD_ORDER (from cards.js, loaded first in
// index.html order) plus built-ins. localStorage/document/$ appear only inside
// functions sanitizeLayout never calls, so a minimal localStorage stub suffices.
const layoutCtx = vm.createContext({
  localStorage: { getItem: () => null, setItem: () => {} },
});
for (const file of ['cards.js', 'layout.js']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', file), 'utf8');
  vm.runInContext(src, layoutCtx, { filename: file });
}
const layoutCardOrder = vm.runInContext('CARD_ORDER', layoutCtx);
const sanitizeLayout = vm.runInContext('sanitizeLayout', layoutCtx);
const wideCards = vm.runInContext('WIDE_CARDS', layoutCtx);

test('sanitizeLayout appends a card missing from the stored order at the end', () => {
  const all = [...layoutCardOrder];
  const missing = all[2];
  const stored = all.filter(cid => cid !== missing).reverse();
  const result = sanitizeLayout({ order: stored, hidden: [], sizes: {}, heights: {} });
  const order = [...result.order];
  assert.equal(order.length, all.length, 'result contains every CARD_IDS entry');
  assert.deepEqual([...order].sort(), [...all].sort(), 'result contains all CARD_IDS');
  assert.deepEqual(order.slice(0, stored.length), stored, 'stored relative order preserved');
  assert.equal(order.at(-1), missing, 'missing card appended at the end');
});

test('sanitizeLayout leaves a complete stored order unchanged', () => {
  const stored = [...layoutCardOrder].reverse();
  const result = sanitizeLayout({ order: stored, hidden: [], sizes: {}, heights: {} });
  assert.deepEqual([...result.order], stored);
});

test('WIDE_CARDS derives from the CARD_MODULES wide flags', () => {
  assert.deepEqual(
    [...wideCards].sort(),
    ['airvpn', 'history', 'latency', 'otherSessions', 'provider'],
    'derived wide set matches the wide card modules'
  );
  const sizes = sanitizeLayout({ order: [], hidden: [], sizes: {}, heights: {} }).sizes;
  for (const cid of wideCards) assert.equal(sizes[cid], 4, `${cid} defaults wide`);
  assert.equal(sizes[layoutCardOrder[0]], 1, 'non-wide card defaults single');
});

test('inclusive step (latency) keeps exact 1/2/5 boundaries', () => {
  assert.equal(niceStep(10, true), 10);
  assert.equal(niceStep(20, true), 20);
  assert.equal(niceStep(24, true), 50); // differs from exclusive: norm 2.4 -> 5 here
  assert.equal(niceStep(50, true), 50);
  assert.equal(niceStep(51, true), 100);
});

test('all 8 public scripts load into one context in index.html order', () => {
  // Permissive stubs for the load-time DOM access in app.js: $().addEventListener
  // bindings, window.matchMedia, applyTheme() and its auth-check IIFE. Everything
  // else in the 8 scripts only declares constants/functions at load time.
  const makeElement = () => ({
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    textContent: '',
    innerHTML: '',
    value: '',
    title: '',
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    append() {},
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    localStorage: storage,
    sessionStorage: storage,
    document: {
      getElementById: makeElement,
      createElement: makeElement,
      documentElement: makeElement(),
      body: makeElement(),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
      addEventListener() {},
      removeEventListener() {},
    },
    fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    getComputedStyle: () => ({ gridTemplateColumns: '1fr 1fr', columnGap: '0px', getPropertyValue: () => '' }),
  };
  const context = vm.createContext(sandbox);
  const files = ['util.js', 'charts.js', 'cards.js', 'servers.js', 'panel.js', 'speedtest.js', 'layout.js', 'app.js'];
  assert.doesNotThrow(() => {
    for (const file of files) {
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', file), 'utf8');
      vm.runInContext(src, context, { filename: file });
    }
  });
  assert.deepEqual(
    [...vm.runInContext('CARD_ORDER', context)],
    ['ip', 'vpn', 'port', 'dns', 'history', 'latency', 'airvpn', 'provider', 'otherSessions'],
    'CARD_ORDER intact after the single-context load'
  );
});

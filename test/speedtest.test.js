const { test } = require('node:test');
const assert = require('node:assert');

const { parseSpeedtestOutput, registerSpeedtestRoutes } = require('../src/speedtest.js');

test('parseSpeedtestOutput returns the last result line and ignores non-JSON lines', () => {
  const stdout = [
    '{"type":"start","timestamp":"2026-01-01T00:00:00Z"}',
    'speedtest warning: not json',
    '{"type":"result","download":{"bandwidth":1}}',
    '{"type":"result","download":{"bandwidth":12345678},"upload":{"bandwidth":3456789},"ping":{"latency":12.3},"server":{"name":"Foo"},"isp":"Bar"}',
  ].join('\n');
  const r = parseSpeedtestOutput(stdout);
  assert.deepStrictEqual(
    { download: r.download.bandwidth, upload: r.upload.bandwidth, ping: r.ping.latency, server: r.server.name, isp: r.isp },
    { download: 12345678, upload: 3456789, ping: 12.3, server: 'Foo', isp: 'Bar' },
  );
});

test('parseSpeedtestOutput throws when no result line exists', () => {
  assert.throws(() => parseSpeedtestOutput('not json\n{"type":"start"}\n'), /No result received/);
});

test('status route is registered with the feature off, the rest only when on', () => {
  const routesFor = (enabled) => {
    const seen = [];
    registerSpeedtestRoutes({ get: p => seen.push(`GET ${p}`), post: p => seen.push(`POST ${p}`) }, { enabled, limiter: () => {} });
    return seen;
  };
  assert.deepStrictEqual(routesFor(false), ['GET /api/speedtest/status']);
  assert.deepStrictEqual(routesFor(true), [
    'GET /api/speedtest/status',
    'POST /api/speedtest',
    'GET /api/speedtest/history',
  ]);
});

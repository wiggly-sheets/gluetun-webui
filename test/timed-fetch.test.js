const test = require('node:test');
const assert = require('node:assert');
const { timedFetch } = require('../src/timed-fetch');

// Headers resolve immediately; the body only settles when the abort signal fires.
function hangingBodyFetch(url, { signal }) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => new Promise((_, reject) => {
      const onAbort = () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }),
  });
}

test('timeout bounds body reads after headers resolve', async () => {
  const res = await timedFetch('https://example.test/slow-body', { timeoutMs: 50, fetchImpl: hangingBodyFetch });
  await assert.rejects(res.json(), err => {
    assert.equal(err.name, 'AbortError');
    return true;
  });
});

test('fast body within timeout resolves fine', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  });
  const res = await timedFetch('https://example.test/fast', { timeoutMs: 100, fetchImpl });
  assert.deepEqual(await res.json(), { ok: true });
});

test('caller signal abort during a pending body read rejects promptly, well before the timeout', async () => {
  const caller = new AbortController();
  const res = await timedFetch('https://example.test/caller-abort-body', {
    timeoutMs: 5000,
    fetchImpl: hangingBodyFetch,
    signal: caller.signal,
  });
  const started = Date.now();
  const body = res.json();
  caller.abort();
  await assert.rejects(body, err => {
    assert.equal(err.name, 'AbortError');
    return true;
  });
  assert.ok(Date.now() - started < 1000, 'body read rejected promptly, not at the 5000ms timeout');
});

test('caller signal abort rejects a pending fetch', async () => {
  const caller = new AbortController();
  const fetchImpl = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      reject(err);
    }, { once: true });
  });
  const pending = timedFetch('https://example.test/caller-abort', { timeoutMs: 1000, fetchImpl, signal: caller.signal });
  caller.abort();
  await assert.rejects(pending, err => {
    assert.equal(err.name, 'AbortError');
    return true;
  });
});

const test = require('node:test');
const assert = require('node:assert');
const { createCache } = require('../src/cache');

test('get always returns a promise, even on a fresh hit', async () => {
  const cache = createCache({ ttlMs: 10, now: () => 0 });
  const miss = cache.get('key', async () => 'v');
  assert.ok(miss instanceof Promise);
  await miss;
  const hit = cache.get('key', async () => 'other');
  assert.ok(hit instanceof Promise);
  assert.equal(await hit, 'v');
});

test('peek reads the last known value without fetching', async () => {
  let clock = 0;
  let calls = 0;
  const cache = createCache({ ttlMs: 10, now: () => clock });
  const fetchFn = async () => { calls++; return 'v'; };

  assert.equal(cache.peek('key'), undefined);
  assert.equal(calls, 0);

  await cache.get('key', fetchFn);
  assert.equal(cache.peek('key'), 'v');
  assert.equal(calls, 1, 'peek does not fetch');

  clock = 11; // stale, still returned
  assert.equal(cache.peek('key'), 'v');
  assert.equal(calls, 1, 'peek does not refresh');
  assert.equal(cache.peek('missing'), undefined);
});

test('cache returns fresh data and coalesces concurrent misses', async () => {
  let clock = 0;
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const cache = createCache({ ttlMs: 10, now: () => clock });
  const fetchFn = async () => { calls++; await gate; return calls; };

  const first = cache.get('key', fetchFn);
  const second = cache.get('key', fetchFn);
  release();

  assert.equal(await first, 1);
  assert.equal(await second, 1);
  assert.equal(calls, 1);

  assert.equal(await cache.get('key', fetchFn), 1);
  assert.equal(calls, 1);

  clock = 11;
  assert.equal(await cache.get('key', fetchFn), 2);
  assert.equal(calls, 2);
});

test('stale-while-revalidate serves the old value while one refresh runs', async () => {
  let clock = 0;
  let calls = 0;
  let release;
  let gate = Promise.resolve();
  const cache = createCache({ ttlMs: 10, staleWhileRevalidate: true, now: () => clock });
  const fetchFn = async () => {
    calls++;
    if (calls > 1) await gate;
    return `v${calls}`;
  };

  assert.equal(await cache.get('key', fetchFn), 'v1');
  clock = 11;
  gate = new Promise(resolve => { release = resolve; });

  assert.equal(await cache.get('key', fetchFn), 'v1');
  assert.equal(calls, 2);
  release();
  await gate;
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(await cache.get('key', fetchFn), 'v2');
  assert.equal(calls, 2);
});

test('a failed stale refresh waits for the negative window instead of retrying every call', async () => {
  let clock = 0;
  let calls = 0;
  const cache = createCache({ ttlMs: 10, staleWhileRevalidate: true, negativeTtlMs: 5, now: () => clock });
  const fresh = async () => { calls++; return 'v1'; };
  await cache.get('key', fresh);

  clock = 11;
  const bad = async () => { calls++; throw new Error('down'); };
  assert.equal(await cache.get('key', bad), 'v1', 'stale value is served');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);

  assert.equal(await cache.get('key', bad), null, 'inside the fail window');
  assert.equal(calls, 2, 'no retry during the fail window');

  clock = 16;
  assert.equal(await cache.get('key', async () => { calls++; return 'v2'; }), 'v1');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await cache.get('key', bad), 'v2');
  assert.equal(calls, 3);
});

test('evicts the oldest entry when maxEntries is reached', async () => {
  let clock = 0;
  const cache = createCache({ ttlMs: 10, maxEntries: 1, now: () => clock });
  assert.equal(await cache.get('a', async () => 1), 1);
  assert.equal(await cache.get('b', async () => 2), 2);

  let calls = 0;
  assert.equal(await cache.get('a', async () => { calls++; return 3; }), 3);
  assert.equal(calls, 1);
});

test('negative cache returns null until the failure window expires', async () => {
  let clock = 0;
  let calls = 0;
  const cache = createCache({ ttlMs: 10, negativeTtlMs: 5, now: () => clock });
  const fail = async () => { calls++; throw new Error('upstream down'); };

  await assert.rejects(cache.get('key', fail), /upstream down/);
  assert.equal(await cache.get('key', fail), null);
  assert.equal(calls, 1);

  clock = 5;
  assert.equal(await cache.get('key', async () => { calls++; return 'ok'; }), 'ok');
  assert.equal(calls, 2);
});

test('onError fires on first-fetch failure, and a throwing onError cannot mask it', async () => {
  const seen = [];
  const cache = createCache({
    ttlMs: 10,
    now: () => 0,
    onError: (err, key) => { seen.push([err, key]); throw new Error('onError boom'); },
  });
  const boom = new Error('upstream down');
  await assert.rejects(cache.get('key', async () => { throw boom; }), err => err === boom);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], boom);
  assert.equal(seen[0][1], 'key');
});

test('onError fires on SWR background refresh failure and the fail window still applies', async () => {
  let clock = 0;
  let calls = 0;
  const seen = [];
  const cache = createCache({
    ttlMs: 10,
    staleWhileRevalidate: true,
    negativeTtlMs: 5,
    now: () => clock,
    onError: (err, key) => seen.push([err, key]),
  });
  await cache.get('key', async () => { calls++; return 'v1'; });

  clock = 11;
  const boom = new Error('refresh down');
  assert.equal(await cache.get('key', async () => { calls++; throw boom; }), 'v1');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], boom);
  assert.equal(seen[0][1], 'key');

  assert.equal(await cache.get('key', async () => { calls++; return 'v2'; }), null, 'fail window still set');
  assert.equal(calls, 2, 'no retry during the fail window');
});

test('deleteIf deletes only when the stored pending or data matches', async () => {
  const cache = createCache({ ttlMs: 10, now: () => 0 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = cache.get('key', async () => { await gate; return 'v'; });

  assert.equal(cache.deleteIf('key', Promise.resolve()), false, 'a different promise does not match');
  assert.equal(cache.get('key', async () => 'other'), pending, 'pending entry kept');

  release();
  assert.equal(await pending, 'v');
  assert.equal(cache.deleteIf('key', 'other'), false, 'a different value does not match');
  assert.equal(cache.peek('key'), 'v', 'data entry kept on mismatch');
  assert.equal(cache.deleteIf('key', 'v'), true, 'matching data deletes');
  assert.equal(cache.peek('key'), undefined);

  let release2;
  const gate2 = new Promise(resolve => { release2 = resolve; });
  const pending2 = cache.get('key2', async () => { await gate2; return 'v2'; });
  assert.equal(cache.deleteIf('key2', pending2), true, 'matching pending deletes');
  release2();
  assert.equal(await pending2, 'v2', 'caller promise still resolves after deleteIf');
});

test('late success does not resurrect a pending entry deleted via deleteIf', async () => {
  const cache = createCache({ ttlMs: 10, now: () => 0 });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = cache.get('key', async () => { await gate; return 'v'; });

  assert.equal(cache.deleteIf('key', pending), true, 'matching pending deletes');
  release();
  assert.equal(await pending, 'v', 'caller promise still resolves after deleteIf');
  assert.equal(cache.peek('key'), undefined, 'late success does not resurrect the entry');
});

test('late SWR refresh does not resurrect an entry deleted during the refresh', async () => {
  let clock = 0;
  let calls = 0;
  let release;
  let gate = Promise.resolve();
  const cache = createCache({ ttlMs: 10, staleWhileRevalidate: true, now: () => clock });
  await cache.get('key', async () => { calls++; return 'v1'; });

  clock = 11;
  gate = new Promise(resolve => { release = resolve; });
  const refreshing = cache.get('key', async () => { calls++; await gate; return 'v2'; });
  assert.equal(await refreshing, 'v1', 'stale value served while refreshing');
  assert.equal(calls, 2);

  assert.equal(cache.deleteIf('key', 'v1'), true, 'matching data deletes during refresh');
  release();
  await gate;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cache.peek('key'), undefined, 'late refresh does not resurrect the entry');
});

// Plain-Node checks (no framework). Run: node src/provider-integrations.test.js
// Exercises the SRP helpers (./proton-srp) and the provider adapter mappings offline —
// no live credentials or network access needed.
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { expandHash, bigIntFromLE, bigIntToLE, modExp, protonHashPassword, protonGenerateProofs } = require('./proton-srp');
const SRP_BYTES = 256;

// A real account number would make the mullvad card check POST to the live API.
delete process.env.MULLVAD_ACCOUNT_NUMBER;

// --- 1. expandHash: output length + known vector (SHA512(x||0..3), x empty) ---
const expEmpty = expandHash(Buffer.alloc(0));
assert.equal(expEmpty.length, 4 * 64, 'expandHash length');
const KNOWN_EMPTY =
  'b8244d028981d693af7b456af8efa4cad63d282e19ff14942c246e50d9351d22704a802a71c3580b6370de4ceb293c324a8423342557d4e5c38438f0e36910ee' +
  '7b54b66836c1fbdd13d2441d9e1434dc62ca677fb68f5fe66a464baadecdbd00576f8d6b5ac3bcc80844b7d50b1cc6603444bbe7cfcf8fc0aa1ee3c636d9e339' +
  'fab848c9b657a853ee37c09cbfdd149d0b3807b191dde9b623ccd95281dd18705b48c89b1503903845bba5753945351fe6b454852760f73529cf01ca8f69dcca' +
  'e45bf5817ddf94aa2f7a407071f0eedc6beb98f768b4cd33d1176d44d1563a45a5d7212290eb7670c6786b13591aedac86478993895e8b24e612014abaa6ba04';
assert.equal(expEmpty.toString('hex'), KNOWN_EMPTY, 'expandHash known vector');

// --- 2. bigIntFromLE / bigIntToLE round-trip ---
for (const n of [0n, 1n, 0x123456789abcdefn, (1n << 2047n) - 1n]) {
  assert.equal(bigIntFromLE(bigIntToLE(n, SRP_BYTES)), n, `LE round-trip ${n}`);
}

// --- 3. Full SRP proof round-trip vs a fabricated server (RFC 3526 group 14 prime) ---
// The prime literal is big-endian; the wire format is little-endian, so reverse before use.
const modulus = Buffer.from(
  'ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f1437' +
  '4fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf05' +
  '98da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3b' +
  'e39e772c180e86039b2783a2ec07a28fb5c55df06f4c52c9de2bcbf6955817183995497cea956ae515d2261898fa051015728e5a8aacaa68ffffffffffffffff',
  'hex'
).reverse();
assert.equal(modulus.length, SRP_BYTES);
const xBytes = protonHashPassword('correct horse battery staple', 4, Buffer.from('0123456789').toString('base64'), modulus);

const N = bigIntFromLE(modulus);
const g = 2n;
const k = bigIntFromLE(expandHash(Buffer.concat([bigIntToLE(g, SRP_BYTES), modulus]))) % N;
const v = modExp(g, bigIntFromLE(xBytes), N);
const b = bigIntFromLE(crypto.randomBytes(32));
const serverEphemeral = bigIntToLE((k * v + modExp(g, b, N)) % N, SRP_BYTES);

const proofs = protonGenerateProofs(modulus, xBytes, serverEphemeral);

// Server recomputes S from (A, u, b) and validates M1/M2
const A = bigIntFromLE(proofs.clientEphemeral);
const u = bigIntFromLE(expandHash(Buffer.concat([proofs.clientEphemeral, serverEphemeral])));
const S = modExp((A * modExp(v, u, N)) % N, b, N);
const sBytes = bigIntToLE(S, SRP_BYTES);
const M1 = expandHash(Buffer.concat([proofs.clientEphemeral, serverEphemeral, sBytes]));
assert.deepEqual(M1, proofs.clientProof, 'M1 agrees with server');
const M2 = expandHash(Buffer.concat([proofs.clientEphemeral, M1, sBytes]));
assert.deepEqual(M2, proofs.expectedServerProof, 'M2 agrees with server');

// --- 4. B = 0 and B = N rejected (go-srp checkParams) ---
assert.throws(() => protonGenerateProofs(modulus, xBytes, Buffer.alloc(SRP_BYTES)), /invalid server ephemeral/);
assert.throws(() => protonGenerateProofs(modulus, xBytes, bigIntToLE(N, SRP_BYTES)), /invalid server ephemeral/);

// --- 5. Provider adapters: match the logged-in server and normalize the card ---
// Field mappings are provider-specific and partly reverse-engineered, so each representative
// adapter is checked against a hand-built server-list entry. No network access.
const { providerIntegrations } = require('./provider-integrations');
// Compare only defined fields: dropping an unused optional key is behavior-neutral.
const plain = value => JSON.parse(JSON.stringify(value));
const adapterCases = [
  ['nordvpn',
    { name: 'Netherlands #123', hostname: 'nl123.nordvpn.com', load: 42, country: 'Netherlands', city: 'Amsterdam' },
    'NL123.NORDVPN.COM',
    { provider: 'nordvpn', serverName: 'Netherlands #123', location: 'Netherlands, Amsterdam', load: 42 }],
  ['mullvad',
    { hostname: 'nl-ams-wg-001', owned: true, country_name: 'Netherlands', city_name: 'Amsterdam' },
    'NL-AMS-WG-001',
    { provider: 'mullvad', serverName: 'nl-ams-wg-001', location: 'Netherlands, Amsterdam', extra: [{ label: 'Owned', value: 'Yes' }] }],
  ['pia',
    { id: 'us_east', name: 'US East', country: 'United States', dns: 'us-east.piaservers.net', portForward: true },
    'US EAST',
    { provider: 'pia', serverName: 'US East', location: 'United States', extra: [{ label: 'Port forwarding', value: 'Yes' }] }],
  ['windscribe',
    { name: 'Amsterdam', country: 'Netherlands', city: 'Amsterdam', hostname: 'nl-1.windscribe.com', dnsHostname: 'nl.dns' },
    'NL-1.WINDSCRIBE.COM',
    { provider: 'windscribe', serverName: 'nl-1.windscribe.com', location: 'Netherlands, Amsterdam' }],
];

for (const [key, entry, candidate, expectedCard] of adapterCases) {
  const adapter = providerIntegrations[key];
  assert.equal(adapter.matchServer([entry], [candidate]), entry, `${key} matches by its documented fields`);
  assert.deepEqual(plain(adapter.buildCard([entry], entry)), plain(expectedCard), `${key} card shape`);
  assert.equal(adapter.buildCard([entry], null), null, `${key} has no card without a match`);
}

;(async () => {
  // --- 6. Authenticated fetchJson: second list call is served from cache (hashed headers key) ---
  // Mock the global fetch timedFetch delegates to; route by URL, count cluster-list calls.
  const originalFetch = globalThis.fetch;
  process.env.SURFSHARK_USER = 'u';
  process.env.SURFSHARK_PASSWORD = 'p';
  let clusterCalls = 0;
  globalThis.fetch = async url => {
    let payload;
    if (url.includes('/v1/auth/login')) {
      payload = { token: 'test-token' };
    } else if (url.includes('/v1/payment/subscriptions/current')) {
      payload = { expiresAt: '2030-01-01T00:00:00Z' };
    } else if (url.includes('/v4/server/clusters/generic')) {
      clusterCalls++;
      payload = [{ connectionName: 'nl-1', country: 'Netherlands', location: 'Amsterdam', region: 'eu', load: 10 }];
    } else {
      throw new Error(`unexpected ${url}`);
    }
    return { ok: true, status: 200, headers: {}, json: async () => payload };
  };
  try {
    const adapter = providerIntegrations.surfshark;
    const list = await adapter.fetchServerList();
    assert.deepEqual(plain(list), [{ hostname: 'nl-1', country: 'Netherlands', city: 'Amsterdam', region: 'eu', load: 10 }], 'surfshark list mapped');
    await adapter.fetchServerList();
    assert.equal(clusterCalls, 1, 'authenticated list served from cache on second call');
    // Let the fire-and-forget subscription prime settle while the mock is still installed.
    await new Promise(resolve => setImmediate(resolve));
    // Fresh primed subscription unwraps to the expiry row.
    const matched = list[0];
    assert.deepEqual(
      plain(adapter.buildCard(list, matched)),
      {
        provider: 'surfshark',
        serverName: 'nl-1',
        location: 'Netherlands, Amsterdam',
        load: 10,
        extra: [{ label: 'Subscription expires', value: '2030-01-01' }],
      },
      'surfshark expiry row from primed subscription'
    );
    // Past twice the 12h subscription TTL the last-known row is hidden.
    const realNow = Date.now;
    Date.now = () => realNow() + 25 * 60 * 60 * 1000;
    try {
      assert.equal(
        plain(adapter.buildCard(list, matched)).extra,
        undefined,
        'surfshark expiry row hidden past 2x subscription TTL'
      );
    } finally {
      Date.now = realNow;
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SURFSHARK_USER;
    delete process.env.SURFSHARK_PASSWORD;
  }
  // --- 7. Mullvad account prime: fresh expiry row shows, past 2x 1h TTL it hides ---
  process.env.MULLVAD_ACCOUNT_NUMBER = 'test-account';
  globalThis.fetch = async url => {
    let payload;
    if (url.includes('/auth/v1/token')) {
      payload = { access_token: 'test-token' };
    } else if (url.includes('/accounts/v1/accounts/me')) {
      payload = { expires: '2030-01-01T00:00:00.000Z' };
    } else if (url.includes('/app/v1/relays')) {
      payload = {
        locations: { 'nl-ams': { country: 'Netherlands', city: 'Amsterdam' } },
        openvpn: { relays: [{ hostname: 'nl-ams-wg-001', owned: true, location: 'nl-ams', active: true }] },
        wireguard: { relays: [] },
        bridge: { relays: [] },
      };
    } else {
      throw new Error(`unexpected ${url}`);
    }
    return { ok: true, status: 200, headers: {}, json: async () => payload };
  };
  try {
    const adapter = providerIntegrations.mullvad;
    const list = await adapter.fetchServerList();
    assert.equal(list[0].hostname, 'nl-ams-wg-001', 'mullvad relay mapped');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(
      plain(adapter.buildCard(list, list[0])),
      {
        provider: 'mullvad',
        serverName: 'nl-ams-wg-001',
        location: 'Netherlands, Amsterdam',
        extra: [
          { label: 'Owned', value: 'Yes' },
          { label: 'Account expires', value: '2030-01-01' },
        ],
      },
      'mullvad expiry row from primed account'
    );
    const realNow = Date.now;
    Date.now = () => realNow() + 3 * 60 * 60 * 1000;
    try {
      assert.deepEqual(
        plain(adapter.buildCard(list, list[0])).extra,
        [{ label: 'Owned', value: 'Yes' }],
        'mullvad expiry row hidden past 2x account TTL'
      );
    } finally {
      Date.now = realNow;
    }
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.MULLVAD_ACCOUNT_NUMBER;
  }

  // Fresh Surfshark adapters per scenario (fresh token/list/subscription caches)
  // without new exports: busting only this module re-runs its top level.
  const freshSurfshark = () => {
    const resolved = require.resolve('./provider-integrations');
    delete require.cache[resolved];
    return require('./provider-integrations').providerIntegrations.surfshark;
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const clusterPayload = [{ connectionName: 'nl-1', country: 'Netherlands', location: 'Amsterdam', region: 'eu', load: 10 }];

  // --- 8. Login 401 (fromLogin): no subscription prime, no second login in the negative window ---
  process.env.SURFSHARK_USER = 'u';
  process.env.SURFSHARK_PASSWORD = 'p';
  let loginCalls = 0;
  let subCalls = 0;
  let listCalls = 0;
  globalThis.fetch = async url => {
    if (url.includes('/v1/auth/login')) {
      loginCalls++;
      return { ok: false, status: 401, headers: {}, json: async () => ({}) };
    }
    if (url.includes('/v1/payment/subscriptions/current')) {
      subCalls++;
      return { ok: true, status: 200, headers: {}, json: async () => ({ expiresAt: '2030-01-01T00:00:00Z' }) };
    }
    if (url.includes('/v4/server/clusters/generic')) {
      listCalls++;
      return { ok: true, status: 200, headers: {}, json: async () => clusterPayload };
    }
    throw new Error(`unexpected ${url}`);
  };
  try {
    const adapter = freshSurfshark();
    assert.equal(await adapter.fetchServerList(), null, 'login 401 returns null');
    assert.equal(await adapter.fetchServerList(), null, 'second call still inside the negative window');
    assert.equal(loginCalls, 1, 'fromLogin 401 does not re-login inside the negative window');
    assert.equal(subCalls, 0, 'no subscription prime when login fails');
    assert.equal(listCalls, 0, 'no list fetch when login fails');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SURFSHARK_USER;
    delete process.env.SURFSHARK_PASSWORD;
  }

  // --- 9. Untagged list 401 evicts the cached token: next call logs in again ---
  process.env.SURFSHARK_USER = 'u';
  process.env.SURFSHARK_PASSWORD = 'p';
  loginCalls = 0;
  listCalls = 0;
  let listStatus = 401;
  globalThis.fetch = async url => {
    if (url.includes('/v1/auth/login')) {
      loginCalls++;
      return { ok: true, status: 200, headers: {}, json: async () => ({ token: 'test-token' }) };
    }
    if (url.includes('/v1/payment/subscriptions/current')) {
      return { ok: true, status: 200, headers: {}, json: async () => ({ expiresAt: '2030-01-01T00:00:00Z' }) };
    }
    if (url.includes('/v4/server/clusters/generic')) {
      listCalls++;
      return listStatus === 200
        ? { ok: true, status: 200, headers: {}, json: async () => clusterPayload }
        : { ok: false, status: 401, headers: {}, json: async () => ({}) };
    }
    throw new Error(`unexpected ${url}`);
  };
  try {
    const adapter = freshSurfshark();
    assert.equal(await adapter.fetchServerList(), null, 'untagged list 401 returns null');
    await settle();
    listStatus = 200;
    const list = await adapter.fetchServerList();
    assert.equal(loginCalls, 2, 'untagged 401 evicted the token: fresh login on the next call');
    assert.equal(listCalls, 2);
    assert.deepEqual(plain(list), [{ hostname: 'nl-1', country: 'Netherlands', city: 'Amsterdam', region: 'eu', load: 10 }], 'list mapped after re-login');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SURFSHARK_USER;
    delete process.env.SURFSHARK_PASSWORD;
  }

  // --- 10. fetchJson key separation: a rotated token fetches again, the same token hits cache ---
  // The token rotates when the primed subscription fetch fails 401 (revoked token):
  // guardedCall evicts it, so the next call logs in and gets the second token.
  process.env.SURFSHARK_USER = 'u';
  process.env.SURFSHARK_PASSWORD = 'p';
  loginCalls = 0;
  listCalls = 0;
  subCalls = 0;
  const tokens = ['tok-a', 'tok-b'];
  let releaseSub;
  const subGate = new Promise(resolve => { releaseSub = resolve; });
  globalThis.fetch = async url => {
    if (url.includes('/v1/auth/login')) {
      loginCalls++;
      return { ok: true, status: 200, headers: {}, json: async () => ({ token: tokens[loginCalls - 1] || 'tok-b' }) };
    }
    if (url.includes('/v1/payment/subscriptions/current')) {
      subCalls++;
      await subGate;
      return { ok: false, status: 401, headers: {}, json: async () => ({}) };
    }
    if (url.includes('/v4/server/clusters/generic')) {
      listCalls++;
      return { ok: true, status: 200, headers: {}, json: async () => clusterPayload };
    }
    throw new Error(`unexpected ${url}`);
  };
  try {
    const adapter = freshSurfshark();
    const first = await adapter.fetchServerList();
    assert.ok(first, 'first list fetched with tok-a');
    assert.equal(listCalls, 1);
    releaseSub();
    await settle();
    assert.equal(subCalls, 1, 'subscription prime fired once with a token');
    const second = await adapter.fetchServerList();
    assert.ok(second, 'second list fetched with tok-b');
    assert.equal(loginCalls, 2, 'revoked tok-a evicted: fresh login');
    assert.equal(listCalls, 2, 'different Authorization fetches again instead of serving tok-a cache');
    await adapter.fetchServerList();
    assert.equal(listCalls, 2, 'same Authorization served from cache');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.SURFSHARK_USER;
    delete process.env.SURFSHARK_PASSWORD;
  }

  console.log('PASS');
})();
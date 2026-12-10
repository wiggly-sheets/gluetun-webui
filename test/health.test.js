const test = require('node:test');
const assert = require('node:assert');
const { createHealthService } = require('../src/health');

const instance = {
  id: '1',
  url: 'http://gluetun:8000',
  forwardedPort: '51820',
};

function fakeGluetun() {
  const calls = [];
  const fetchGluetun = async (_instance, endpoint) => {
    calls.push(endpoint);
    if (endpoint === '/v1/vpn/status') return { status: 'running' };
    if (endpoint === '/v1/publicip/ip') return { public_ip: '203.0.113.5', hostname: 'server.example' };
    if (endpoint === '/v1/portforward') return { port: 0 };
    if (endpoint === '/v1/dns/status') return { status: 'running' };
    if (endpoint === '/v1/vpn/settings') {
      return {
        type: 'wireguard',
        provider: { name: 'unknown-provider', server_selection: { names: ['s1'], hostnames: ['h1'], vpn: 'wireguard' } },
      };
    }
    throw new Error(`unexpected ${endpoint}`);
  };
  return { fetchGluetun, calls };
}

test('getHealth coalesces concurrent polls and merges the forwarded port', async () => {
  let clock = 1000;
  const { fetchGluetun, calls } = fakeGluetun();
  const fetchImpl = async () => ({ ok: true, json: async () => ({ ip: '2001:db8::1' }) });
  const service = createHealthService({ fetchGluetun, fetchImpl, now: () => clock });

  const [first, second] = await Promise.all([
    service.getHealth(instance),
    service.getHealth(instance),
  ]);

  assert.equal(calls.length, 5);
  assert.equal(first.allFailed, false);
  assert.equal(second.portForwarded.data.port, 51820);
  assert.deepEqual(first.portForwarded.data.ports, [51820]);
  assert.equal(first.vpnSettings.data.provider.name, 'unknown-provider');

  // Inside the coalescing window the cached entry is reused.
  await service.getHealth(instance);
  assert.equal(calls.length, 5);

  // After the window a fresh batch runs.
  clock += 2000;
  await service.getHealth(instance);
  assert.equal(calls.length, 10);
});

test('invalidate discards an in-flight batch instead of caching it', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let blockFirstStatus = true;
  const calls = [];
  const fetchGluetun = async (_instance, endpoint) => {
    calls.push(endpoint);
    if (endpoint === '/v1/vpn/status') {
      if (blockFirstStatus) { blockFirstStatus = false; await gate; }
      return { status: 'running' };
    }
    if (endpoint === '/v1/publicip/ip') return { public_ip: '203.0.113.5' };
    if (endpoint === '/v1/portforward') return { port: 0 };
    if (endpoint === '/v1/dns/status') return { status: 'running' };
    if (endpoint === '/v1/vpn/settings') return { type: 'wireguard', provider: { name: 'unknown-provider' } };
    throw new Error(`unexpected ${endpoint}`);
  };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ ip: '2001:db8::1' }) });
  const service = createHealthService({ fetchGluetun, fetchImpl, now: () => 1000 });

  const first = service.getHealth(instance);
  await new Promise(resolve => setImmediate(resolve));
  service.invalidate(instance.id);
  release();
  await first;

  // The invalidated batch must not have cached its result: this call starts a new batch.
  await service.getHealth(instance);
  assert.equal(calls.filter(c => c === '/v1/vpn/status').length, 2);
});

test('a late-failing invalidated batch does not delete the newer pending entry', async () => {
  const raceInstance = { ...instance, id: 'race-1' };
  let releaseFirst;
  let releaseSecond;
  const gateFirst = new Promise(resolve => { releaseFirst = resolve; });
  const gateSecond = new Promise(resolve => { releaseSecond = resolve; });
  let settingsCalls = 0;
  const evilSettings = { type: 'wireguard' };
  Object.defineProperty(evilSettings, 'provider', {
    get() { throw new Error('provider getter boom'); },
  });
  const fetchGluetun = async (_instance, endpoint) => {
    if (endpoint === '/v1/vpn/status') return { status: 'running' };
    if (endpoint === '/v1/publicip/ip') return { public_ip: '203.0.113.5' };
    if (endpoint === '/v1/portforward') return { port: 0 };
    if (endpoint === '/v1/dns/status') return { status: 'running' };
    if (endpoint === '/v1/vpn/settings') {
      settingsCalls++;
      if (settingsCalls === 1) { await gateFirst; return evilSettings; }
      if (settingsCalls === 2) await gateSecond;
      return { type: 'wireguard', provider: { name: 'unknown-provider' } };
    }
    throw new Error(`unexpected ${endpoint}`);
  };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ ip: '2001:db8::1' }) });
  const service = createHealthService({ fetchGluetun, fetchImpl, now: () => 1000 });

  const first = service.getHealth(raceInstance);
  await new Promise(resolve => setImmediate(resolve));
  service.invalidate(raceInstance.id);
  const second = service.getHealth(raceInstance);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settingsCalls, 2);

  releaseFirst();
  await assert.rejects(first, /provider getter boom/);

  // The late failure must not have evicted the second batch: a third caller
  // still coalesces onto it instead of starting a new batch.
  const third = service.getHealth(raceInstance);
  assert.equal(third, second);
  assert.equal(settingsCalls, 2);

  releaseSecond();
  assert.equal((await second).allFailed, false);
  await third;
});

test('AirVPN stale session for the same device is not listed as another session', async () => {
  const airInstance = { ...instance, id: 'air-stale', airVpnApiKey: 'test-key' };
  const fetchImpl = async url => {
    if (url.startsWith('https://api6.ipify.org')) {
      return { ok: true, json: async () => ({ ip: '2001:db8::1' }) };
    }
    if (url.includes('service=status')) {
      return { ok: true, json: async () => ({ servers: [] }) };
    }
    if (url.includes('service=userinfo')) {
      return {
        ok: true,
        json: async () => ({
          sessions: [
            { device_name: 'Macbook', server_name: 'Tarazed', exit_ip: '203.0.113.5', vpn_ip: '10.0.0.1' },
            { device_name: 'Macbook', server_name: 'Situla', exit_ip: '203.0.113.99', vpn_ip: '10.0.0.1' },
            { device_name: 'Raspberry Pi', server_name: 'Praecipua', exit_ip: '203.0.113.7', vpn_ip: '10.0.0.2' },
          ],
        }),
      };
    }
    throw new Error(`unexpected ${url}`);
  };
  const service = createHealthService({
    fetchGluetun: fakeGluetun().fetchGluetun,
    fetchImpl,
    now: () => 1000,
  });

  const health = await service.getHealth(airInstance);
  assert.equal(health.airVpnUserInfo.data.connection.server_name, 'Tarazed');
  assert.deepEqual(health.airVpnSessions.map(s => s.device_name), ['Raspberry Pi']);
});

test('AirVPN account card renders from the session when the server list has no match', async () => {
  const airInstance = { ...instance, id: 'air-nomatch', airVpnApiKey: 'test-key' };
  const fetchImpl = async url => {
    if (url.startsWith('https://api6.ipify.org')) {
      return { ok: true, json: async () => ({ ip: '2001:db8::1' }) };
    }
    if (url.includes('service=status')) {
      return { ok: true, json: async () => ({ servers: [{ public_name: 'Athebyne', health: 'ok' }] }) };
    }
    if (url.includes('service=userinfo')) {
      return {
        ok: true,
        json: async () => ({
          sessions: [{ device_name: 'Raspberry Pi', server_name: 'Tarazed', server_country: 'Netherlands', server_location: 'Alblasserdam', exit_ip: '203.0.113.5' }],
        }),
      };
    }
    throw new Error(`unexpected ${url}`);
  };
  const service = createHealthService({ fetchGluetun: fakeGluetun().fetchGluetun, fetchImpl, now: () => 1000 });

  const health = await service.getHealth(airInstance);
  assert.equal(health.airVpnServer.ok, true);
  assert.equal(health.airVpnServer.data.public_name, 'Tarazed');
  assert.equal(health.airVpnServer.data.location, 'Alblasserdam');
  assert.equal(health.airVpnSessions.length, 0);
});

test('AirVPN sessions are split into local and other by exit IP', async () => {
  const airInstance = { ...instance, id: 'air', airVpnApiKey: 'test-key' };
  const fetchImplFor = exitIp => async url => {
    if (url.startsWith('https://api6.ipify.org')) {
      return { ok: true, json: async () => ({ ip: '2001:db8::1' }) };
    }
    if (url.includes('service=status')) {
      return { ok: true, json: async () => ({ servers: [{ public_name: 'Athebyne', health: 'ok', currentload: 42, bw: 1000, bw_max: 2000, users: 17 }] }) };
    }
    if (url.includes('service=userinfo')) {
      return {
        ok: true,
        json: async () => ({ connection: { device_name: 'Raspberry Pi', server_name: 'Athebyne', exit_ip: exitIp } }),
      };
    }
    throw new Error(`unexpected ${url}`);
  };

  const matching = createHealthService({
    fetchGluetun: fakeGluetun().fetchGluetun,
    fetchImpl: fetchImplFor('203.0.113.5'),
    now: () => 1000,
  });
  const mismatching = createHealthService({
    fetchGluetun: fakeGluetun().fetchGluetun,
    fetchImpl: fetchImplFor('198.51.100.9'),
    now: () => 1000,
  });

  const local = await matching.getHealth(airInstance);
  assert.equal(local.airVpnUserInfo.data.connection.device_name, 'Raspberry Pi');
  assert.equal(local.airVpnSessions.length, 0);

  const remote = await mismatching.getHealth(airInstance);
  assert.equal(remote.airVpnUserInfo.ok, false);
  assert.equal(remote.airVpnSessions.length, 1);
  assert.equal(remote.airVpnSessions[0].device_name, 'Raspberry Pi');
  assert.equal(remote.airVpnSessions[0].server_users, 17);
  assert.equal(remote.airVpnSessions[0].server_load, 42);
});

test('public IPv6: fresh value, stale under 15 min on failure, hidden past 15 min', async () => {
  let clock = 1000;
  let ipifyCalls = 0;
  let ipifyFails = false;
  const fetchImpl = async url => {
    if (!url.startsWith('https://api6.ipify.org')) throw new Error(`unexpected ${url}`);
    ipifyCalls++;
    if (ipifyFails) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, json: async () => ({ ip: '2001:db8::1' }) };
  };
  const service = createHealthService({ fetchGluetun: fakeGluetun().fetchGluetun, fetchImpl, now: () => clock });

  assert.deepEqual(await service.fetchPublicIpv6(), { ipv6: '2001:db8::1' });
  const fresh = await service.getHealth(instance);
  assert.deepEqual(fresh.publicIpv6, { ok: true, data: { ipv6: '2001:db8::1' } });
  assert.equal(ipifyCalls, 1); // within TTL: served from cache, no second lookup

  // Past the 5 min TTL the lookup fails; the stale value still shows under 15 min.
  clock += 10 * 60 * 1000;
  ipifyFails = true;
  const stale = await service.getHealth(instance);
  assert.deepEqual(stale.publicIpv6, { ok: true, data: { ipv6: '2001:db8::1' } });
  assert.deepEqual(await service.fetchPublicIpv6(), { ipv6: '2001:db8::1' });

  // Past 15 min from the successful lookup the value is hidden and direct reads return null.
  clock += 6 * 60 * 1000;
  const hidden = await service.getHealth(instance);
  assert.equal(hidden.publicIpv6.ok, false);
  assert.equal(await service.fetchPublicIpv6(), null);
});

test('two AirVPN keys fetch userinfo per key and never share session data', async () => {
  const instanceA = { ...instance, id: 'air-key-a', airVpnApiKey: 'key-a' };
  const instanceB = { ...instance, id: 'air-key-b', airVpnApiKey: 'key-b' };
  const userinfoCalls = { 'key-a': 0, 'key-b': 0 };
  const fetchImpl = async url => {
    if (url.startsWith('https://api6.ipify.org')) {
      return { ok: true, json: async () => ({ ip: '2001:db8::1' }) };
    }
    const params = new URL(url).searchParams;
    if (params.get('service') === 'status') {
      return { ok: true, json: async () => ({ servers: [{ public_name: 'Athebyne', health: 'ok' }] }) };
    }
    if (params.get('service') === 'userinfo') {
      const apiKey = params.get('key');
      userinfoCalls[apiKey] = (userinfoCalls[apiKey] || 0) + 1;
      const device = apiKey === 'key-a' ? 'Device A' : 'Device B';
      return {
        ok: true,
        json: async () => ({
          sessions: [{ device_name: device, server_name: 'Athebyne', exit_ip: '203.0.113.5' }],
        }),
      };
    }
    throw new Error(`unexpected ${url}`);
  };
  const service = createHealthService({ fetchGluetun: fakeGluetun().fetchGluetun, fetchImpl, now: () => 1000 });

  const healthA = await service.getHealth(instanceA);
  const healthB = await service.getHealth(instanceB);

  assert.deepEqual(userinfoCalls, { 'key-a': 1, 'key-b': 1 }, 'userinfo fetched once per apiKey');
  assert.equal(healthA.airVpnUserInfo.data.connection.device_name, 'Device A');
  assert.equal(healthB.airVpnUserInfo.data.connection.device_name, 'Device B', 'second key does not receive first key userinfo');
});

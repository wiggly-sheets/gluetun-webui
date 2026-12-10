// --- Provider integrations ---
// Generic per-provider server cards. Adapters are additive: register one here and
// the health batch calls it for any instance whose gluetun provider matches.
// Each adapter: { fetchServerList, matchServer, buildCard }
//   fetchServerList(): Promise<Array> — fetch + cache the provider's server list
//   matchServer(list, candidates): Object|null — find the entry for the connected server
//   buildCard(list, matched): Object|null — normalized card data
// Card shape: { provider, serverName, location?, load?, extra?: [{label, value}] }
//
// Auth-based adapters (surfshark, protonvpn): fetchServerList returns null when the
// required credential env vars are unset — no card, no network call, no error spam.

const crypto = require('crypto');
const { getConfigValue } = require('./config');
const { createCache } = require('./cache');
const { timedFetch } = require('./timed-fetch');
const { pgpClearSignedToBytes, protonHashPassword, protonGenerateProofs } = require('./proton-srp');

const PROVIDER_TTL_MS = {
  nordvpn: 5 * 60 * 1000,    // load changes often
  mullvad: 60 * 60 * 1000,   // relays are static
  privado: 60 * 60 * 1000,   // hourly export
  ivpn: 5 * 60 * 1000,       // load changes often
  pia: 60 * 60 * 1000,       // regions are static
  windscribe: 60 * 60 * 1000, // locations are static
  surfshark: 5 * 60 * 1000,  // load changes often
  protonvpn: 10 * 60 * 1000, // load + status change
};

const DEFAULT_TIMEOUT_MS = 4000;

// Server lists are public data shared by all instances. The key adds the headers because an
// authenticated list must never be served from another token's entry.
// maxEntries: authed keys carry a token fingerprint, so old tokens would accumulate.
const fetchJsonCache = createCache({ staleWhileRevalidate: true, maxEntries: 50 });

// Expiry payloads are cached wrapped as { value, fetchedAt }. peekBounded unwraps the
// value only while its age is at most twice the cache TTL, so a permanently failing
// refresh cannot pin the last-known expiry on the card forever. Hide-by-null otherwise.
function peekBounded(cache, key, ttlMs) {
  const payload = cache.peek(key);
  if (!payload || typeof payload.fetchedAt !== 'number') return null;
  return Date.now() - payload.fetchedAt <= 2 * ttlMs ? payload.value : null;
}

async function fetchOne(url, { timeoutMs, transform, text, headers }) {
  const res = await timedFetch(url, {
    timeoutMs,
    redirect: 'error',
    ...(headers ? { headers } : {}),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  const data = text ? await res.text() : await res.json();
  return transform ? transform(data) : data;
}

async function fetchJson(url, { ttlMs, timeoutMs = DEFAULT_TIMEOUT_MS, transform = null, text = false, headers = null }) {
  // Stale hits return immediately while one background refresh runs; a failed first
  // fetch is dropped so the next call retries.
  const key = headers ? `${url}\n${crypto.createHash('sha256').update(JSON.stringify(headers)).digest('hex')}` : url;
  return fetchJsonCache.get(key, () => fetchOne(url, { timeoutMs, transform, text, headers }), ttlMs);
}

// Match the connected server against any of the candidate names across the given fields, case-insensitively
function matchBy(list, candidates, fields) {
  if (!list || !candidates || !candidates.length) return null;
  const needles = new Set(candidates.filter(Boolean).map(c => c.toLowerCase()));
  return list.find(entry => fields.some(f => needles.has(String(entry[f] || '').toLowerCase()))) || null;
}

// --- Mullvad account expiry (optional, requires MULLVAD_ACCOUNT_NUMBER) ---
const MULLVAD_ACCOUNT_TTL_MS = 60 * 60 * 1000;
// Negative cache: after a failure (e.g. invalid account number) don't retry every poll
const MULLVAD_ACCOUNT_FAIL_TTL_MS = 5 * 60 * 1000;

// Last known account data. buildCard reads it with peek(), so the card never waits.
const mullvadAccountCache = createCache({
  ttlMs: MULLVAD_ACCOUNT_TTL_MS,
  now: Date.now,
  staleWhileRevalidate: true,
  negativeTtlMs: MULLVAD_ACCOUNT_FAIL_TTL_MS,
  onError: err => console.error('[provider][mullvad] account fetch failed:', err.message),
});

async function mullvadFetchAccount(accountNumber) {
  const tokenRes = await timedFetch('https://api.mullvad.net/auth/v1/token', {
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account_number: accountNumber }),
  });
  if (!tokenRes.ok) throw new Error(`token HTTP ${tokenRes.status}`);
  const tokenData = await tokenRes.json();
  const token = tokenData.access_token || tokenData.token;
  if (!token) throw new Error('no access_token in token response');

  const acctRes = await timedFetch('https://api.mullvad.net/accounts/v1/accounts/me', {
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!acctRes.ok) throw new Error(`account HTTP ${acctRes.status}`);
  const acct = await acctRes.json();
  return { expires: acct.expires || null };
}

// Fire-and-forget from fetchServerList: never block the card on the account fetch. A failure
// is negative-cached (retried after the fail TTL) and only logs; the expiry row is optional.
function primeMullvadAccount() {
  const accountNumber = getConfigValue('MULLVAD_ACCOUNT_NUMBER');
  if (!accountNumber) return;
  // The cache onError owns failure logging; this catch only prevents an unhandled rejection.
  mullvadAccountCache
    .get('account', async () => ({ value: await mullvadFetchAccount(accountNumber), fetchedAt: Date.now() }))
    .catch(() => {});
}

// Authenticated fetch with timeout; follows redirects (auth hosts shuffle between APIs).
// Throws Error with .status on non-2xx so callers can react to 401s (revoked token).
// loginCall tags login-HTTP failures with .fromLogin so the token cache isn't invalidated
// on a bad password — a 401 from the login itself means credentials, not a stale token.
async function authFetch(url, opts = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...fetchOpts } = opts;
  const res = await timedFetch(url, { timeoutMs, redirect: 'follow', ...fetchOpts });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return { data: await res.json(), headers: res.headers };
}

async function loginCall(url, opts) {
  try {
    return await authFetch(url, opts);
  } catch (err) {
    err.fromLogin = true; // login failure, not a stale token — keep the negative cache
    throw err;
  }
}

// Auth token cache, one entry per provider. Tokens are credentials: never expose them in
// cards or logs. A failing login is negative-cached and retried after the fail TTL.
const tokenCache = createCache({
  negativeTtlMs: 5 * 60 * 1000,
});

// One place owns a failed authenticated provider call: a 401 from an API call (not from the
// login endpoint) means the cached token is stale, so evict it and re-login on the next poll.
// Logs once and reports failure; a caller turns that into null (list) or a cache-retried throw.
async function guardedCall(provider, label, fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    if (err.status === 401 && !err.fromLogin) tokenCache.delete(provider);
    console.error(`[provider][${provider}]${label} ${err.message}`);
    return { ok: false, value: null };
  }
}

function cleanCard(card) {
  return {
    provider: card.provider,
    serverName: card.serverName,
    location: card.location || undefined,
    load: typeof card.load === 'number' ? card.load : undefined,
    extra: card.extra && card.extra.length ? card.extra : undefined,
  };
}

// ~29MB raw list -> ~2-3MB: cache only the fields the card needs
const slimNordvpnServers = servers => servers.map(s => ({
  name: s.name,
  hostname: s.hostname,
  load: s.load,
  country: s.locations?.[0]?.country?.name,
  city: s.locations?.[0]?.country?.city?.name,
}));

// --- Surfshark (auth-based) ---
// https://github.com/Incognito-Coder/Wiregen (wiregen.py) and gluetun PR #1560
// (qdm12/gluetun internal/provider/surfshark): login POST /v1/auth/login with
// {username, password} returns the field `token`; the generic cluster list is
// GET /v4/server/clusters/generic with fields connectionName, country, location,
// region, load (load confirmed live — the public endpoint returns it unauthenticated);
// account info GET /v1/payment/subscriptions/current returns {name, expiresAt}.
const SURFSHARK_TOKEN_TTL_MS = 30 * 60 * 1000;
const SURFSHARK_SUB_TTL_MS = 12 * 60 * 60 * 1000;
const SURFSHARK_SUB_FAIL_TTL_MS = 5 * 60 * 1000;
// Subscription row: 12h TTL, retried 5 min after a failure, stale served while refreshing.
const surfsharkSubCache = createCache({
  ttlMs: SURFSHARK_SUB_TTL_MS,
  now: Date.now,
  staleWhileRevalidate: true,
  negativeTtlMs: SURFSHARK_SUB_FAIL_TTL_MS,
  // Errors tagged .logged were already logged by guardedCall; log the rest exactly once here.
  onError: err => { if (!err.logged) console.error('[provider][surfshark] subscription fetch failed:', err.message); },
});

async function surfsharkLogin() {
  const res = await loginCall('https://api.surfshark.com/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=utf-8', Accept: 'application/json' },
    body: JSON.stringify({
      username: getConfigValue('SURFSHARK_USER'),
      password: getConfigValue('SURFSHARK_PASSWORD'),
    }),
  });
  const token = res.data.token || res.data.accessToken;
  if (!token) throw new Error('no token in login response');
  return token;
}

async function fetchSurfsharkSubscription(token) {
  const res = await guardedCall('surfshark', ' subscription fetch failed:', async () => {
    // A token threaded from fetchServerList avoids a second cache read; only a
    // caller without one falls back to the token cache.
    let effectiveToken = token;
    if (effectiveToken === undefined) effectiveToken = await tokenCache.get('surfshark', surfsharkLogin, SURFSHARK_TOKEN_TTL_MS);
    if (!effectiveToken) return null; // negative-cached login failure
    const sub = await authFetch('https://api.surfshark.com/v1/payment/subscriptions/current', {
      headers: { Authorization: `Bearer ${effectiveToken}`, Accept: 'application/json' },
    });
    return sub.data;
  });
  // Throw so the cache applies its negative TTL; a missing token is also retried, not pinned
  // for the full subscription TTL. A guardedCall failure was already logged there, so tag the
  // thrown error to keep the cache onError from logging a second generic line.
  if (!res.ok) {
    const err = new Error('surfshark subscription unavailable');
    err.logged = true;
    throw err;
  }
  if (!res.value) throw new Error('surfshark subscription unavailable');
  return res.value;
}

// Fire-and-forget like mullvad's account fetch: never block the card. The expiry row shows
// up on a later poll; a failure is negative-cached and retried after the fail TTL.
function primeSurfsharkSubscription(token) {
  surfsharkSubCache
    .get('current', async () => ({ value: await fetchSurfsharkSubscription(token), fetchedAt: Date.now() }))
    .catch(() => {});
}

function surfsharkExpiryRow() {
  const sub = peekBounded(surfsharkSubCache, 'current', SURFSHARK_SUB_TTL_MS);
  const expiry = sub?.expiresAt || sub?.expires_on;
  if (!expiry) return [];
  let date;
  if (/^\d+$/.test(String(expiry))) {
    const numeric = Number(expiry);
    // Unix seconds (< 1e12) vs epoch milliseconds — normalize before creating the Date
    date = new Date(numeric < 1e12 ? numeric * 1000 : numeric).toISOString();
  } else {
    date = String(expiry); // ISO string
  }
  return [{ label: 'Subscription expires', value: date.slice(0, 10) }];
}

// --- ProtonVPN (auth-based, SRP-6a) ---
// ponytail: SRP handshake built from reverse-engineered docs, unverified against a live account — test with real credentials
//
// Flow (2026, confirmed live against api.protonvpn.ch):
//  1. POST /auth/v4/sessions (empty body, with app headers) -> {AccessToken, UID}. Required:
//     the old two-step flow (info without a session) is dead — it returns 401 "Invalid access token".
//  2. POST /auth/v4/info {Username, Intent: "Proton"} with Bearer + x-pm-uid ->
//     {Code:1000, Modulus (PGP clearsigned), Salt (base64, 10 bytes), ServerEphemeral (base64),
//     SRPSession (hex), Version:4}.
//  3. SRP proofs (crypto and math notes: ./proton-srp).
//  4. POST /auth/v4 {Username, ClientEphemeral: b64(A), ClientProof: b64(M1), SRPSession} ->
//     {Code:1000, AccessToken, UID, ServerProof}. 2FA accounts set TwoFactor / 2FA.Enabled
//     (or return Code 8003) and are NOT supported — no TOTP.
//  5. GET /vpn/v2/logicals with Authorization: Bearer <AccessToken> + x-pm-uid.
const PROTON_API = 'https://api.protonvpn.ch';
const PROTON_TOKEN_TTL_MS = 60 * 60 * 1000;
const PROTON_HEADERS = {
  'User-Agent': 'ProtonVPN/5.15.95 (Android)',
  'x-pm-appversion': 'android-vpn@5.15.95.5-dev+play',
  'x-pm-apiversion': '4',
  Accept: 'application/vnd.protonmail.v1+json',
};

async function protonLogin() {
  const username = getConfigValue('PROTONVPN_USER');
  const password = getConfigValue('PROTONVPN_PASSWORD');

  // Anonymous session bootstrap (see flow comment above)
  const sessionRes = await loginCall(`${PROTON_API}/auth/v4/sessions`, {
    method: 'POST',
    headers: { ...PROTON_HEADERS, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const anonToken = sessionRes.data.AccessToken;
  const anonUid = sessionRes.data.UID || '';
  if (!anonToken) throw new Error('no access token in session response');

  const sessionHeaders = {
    ...PROTON_HEADERS,
    'Content-Type': 'application/json',
    Authorization: `Bearer ${anonToken}`,
    ...(anonUid ? { 'x-pm-uid': anonUid } : {}),
  };

  const infoRes = await loginCall(`${PROTON_API}/auth/v4/info`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ Username: username, Intent: 'Proton' }),
  });
  const info = infoRes.data;
  if (info.Code !== undefined && info.Code !== 1000) throw new Error(`auth/info code ${info.Code}: ${info.Error || ''}`);
  const { Modulus, Salt, ServerEphemeral, SRPSession, Version } = info;
  if (!Modulus || !Salt || !ServerEphemeral || !SRPSession) throw new Error('incomplete auth/info response');

  const modulus = pgpClearSignedToBytes(Modulus);
  const serverEphemeral = Buffer.from(ServerEphemeral, 'base64');
  const x = protonHashPassword(password, Number(Version || 4), Salt, modulus);
  const proofs = protonGenerateProofs(modulus, x, serverEphemeral);

  const authRes = await loginCall(`${PROTON_API}/auth/v4`, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      Username: username,
      ClientEphemeral: proofs.clientEphemeral.toString('base64'),
      ClientProof: proofs.clientProof.toString('base64'),
      SRPSession,
    }),
  });
  const auth = authRes.data;

  // Accounts with 2FA enabled are not supported (no TOTP implementation)
  if (auth.Code === 8003 || Number(auth.TwoFactor || 0) > 0 || Number(auth['2FA']?.Enabled || 0) > 0) {
    throw new Error('PROTONVPN 2FA not supported');
  }
  if (auth.Code !== undefined && auth.Code !== 1000) throw new Error(`auth code ${auth.Code}: ${auth.Error || ''}`);
  if (auth.ServerProof && auth.ServerProof !== proofs.expectedServerProof.toString('base64')) {
    throw new Error('server proof mismatch (wrong username or password)');
  }
  if (!auth.AccessToken) throw new Error('no access token in auth response');
  return { token: auth.AccessToken, uid: auth.UID || anonUid };
}

const providerIntegrations = {
  nordvpn: {
    async fetchServerList() {
      // Default response is only 100 servers; the full list is required to match an arbitrary connection.
      // 15s timeout: this is the big list (~29MB). The other providers' lists are small and keep the 4s default.
      return fetchJson('https://api.nordvpn.com/v1/servers?limit=9999', {
        ttlMs: PROVIDER_TTL_MS.nordvpn,
        timeoutMs: 15000,
        transform: slimNordvpnServers,
      });
    },
    matchServer(list, candidates) {
      // gluetun may store the display name or the hostname in server_selection — match both
      return matchBy(list, candidates, ['name', 'hostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'nordvpn',
        serverName: matched.name,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
        load: matched.load,
      });
    },
  },

  mullvad: {
    async fetchServerList() {
      primeMullvadAccount(); // non-blocking: the expiry row appears on a later poll
      const data = await fetchJson('https://api.mullvad.net/app/v1/relays', { ttlMs: PROVIDER_TTL_MS.mullvad });
      const locations = data.locations || {};
      const seen = new Set();
      return [data.openvpn, data.wireguard, data.bridge]
        .flatMap(group => (group?.relays || []))
        .filter(r => r.active)
        .map(r => ({
          hostname: r.hostname,
          owned: r.owned,
          location: r.location,
          country_name: locations[r.location]?.country,
          city_name: locations[r.location]?.city,
        }))
        // The same hostname appears in openvpn/wireguard/bridge groups — keep the first
        .filter(r => !seen.has(r.hostname) && seen.add(r.hostname));
    },
    matchServer(list, candidates) {
      return matchBy(list, candidates, ['hostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      const extra = [{ label: 'Owned', value: matched.owned ? 'Yes' : 'No' }];
      // Synchronous last-known value, hidden once older than twice the account TTL;
      // fetchServerList primes the cache, so this never waits.
      const account = peekBounded(mullvadAccountCache, 'account', MULLVAD_ACCOUNT_TTL_MS);
      if (account?.expires) {
        extra.push({ label: 'Account expires', value: String(account.expires).slice(0, 10) });
      }
      return cleanCard({
        provider: 'mullvad',
        serverName: matched.hostname,
        location: [matched.country_name, matched.city_name].filter(Boolean).join(', '),
        extra,
      });
    },
  },

  privado: {
    async fetchServerList() {
      const data = await fetchJson('https://privadovpn.com/apps/servers_export.json', { ttlMs: PROVIDER_TTL_MS.privado });
      return data.servers || [];
    },
    matchServer(list, candidates) {
      return matchBy(list, candidates, ['hostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'privado',
        serverName: matched.hostname,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
        load: matched.load,
      });
    },
  },

  ivpn: {
    async fetchServerList() {
      // Live status (per-server load + country/city). The old /v4/status path 404s;
      // the status page points to /v4/servers/stats which carries the same fields plus load.
      return fetchJson('https://api.ivpn.net/v4/servers/stats', {
        ttlMs: PROVIDER_TTL_MS.ivpn,
        transform: data => (data.servers || [])
          .filter(s => s.is_active && !s.in_maintenance)
          .map(s => ({
            gateway: s.gateway,
            hostname: s.hostnames?.openvpn || s.gateway,
            wgHostname: s.hostnames?.wireguard || s.gateway,
            country: s.country,
            city: s.city,
            load: s.load,
          })),
      });
    },
    matchServer(list, candidates) {
      // gluetun stores either the OpenVPN gateway or the WireGuard hostname in server_selection
      return matchBy(list, candidates, ['gateway', 'hostname', 'wgHostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'ivpn',
        serverName: matched.gateway,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
        load: matched.load,
      });
    },
  },

  pia: {
    async fetchServerList() {
      // The response is JSON on the first line followed by a newline + base64 signature;
      // parse the first line instead of the whole body.
      return fetchJson('https://serverlist.piaservers.net/vpninfo/servers/v4', {
        ttlMs: PROVIDER_TTL_MS.pia,
        text: true,
        transform: raw => JSON.parse(raw.split('\n')[0]).regions.map(r => ({
          id: r.id,
          name: r.name,
          country: r.country,
          dns: r.dns,
          portForward: r.port_forward,
        })),
      });
    },
    matchServer(list, candidates) {
      // gluetun may store the region display name, region id, or DNS hostname
      return matchBy(list, candidates, ['name', 'id', 'dns']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'pia',
        serverName: matched.name,
        location: matched.country,
        extra: [{ label: 'Port forwarding', value: matched.portForward ? 'Yes' : 'No' }],
      });
    },
  },

  windscribe: {
    async fetchServerList() {
      return fetchJson('https://assets.windscribe.com/serverlist/mob-v2/0/0', {
        ttlMs: PROVIDER_TTL_MS.windscribe,
        transform: data => (data.data || []).flatMap(loc =>
          (loc.groups || []).map(g => ({
            name: loc.name,
            country: loc.country || loc.country_code, // full name when present, code otherwise
            city: g.city,
            hostname: g.ovpn_x509,
            wgEndpoint: g.wg_endpoint,
            dnsHostname: loc.dns_hostname,
          }))
        ),
      });
    },
    matchServer(list, candidates) {
      // gluetun stores the location name, city, or a per-city hostname in server_selection
      return matchBy(list, candidates, ['name', 'city', 'hostname', 'wgEndpoint', 'dnsHostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'windscribe',
        serverName: matched.hostname || matched.city,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
      });
    },
  },

  surfshark: {
    // ponytail: /v4/server/clusters/generic shape (connectionName, country, location, region)
    // reverse-engineered from wiregen.py (Incognito-Coder/Wiregen) — verify the field
    // mapping against a live account with real credentials before trusting card output.
    async fetchServerList() {
      // Opt-in: no credentials -> no card, no network call, no errors
      if (!(getConfigValue('SURFSHARK_USER') && getConfigValue('SURFSHARK_PASSWORD'))) return null;
      const res = await guardedCall('surfshark', '', async () => {
        const token = await tokenCache.get('surfshark', surfsharkLogin, SURFSHARK_TOKEN_TTL_MS);
        if (!token) return null; // negative-cached login failure
        primeSurfsharkSubscription(token); // non-blocking: expiry row appears on a later poll
        return fetchJson('https://api.surfshark.com/v4/server/clusters/generic', {
          ttlMs: PROVIDER_TTL_MS.surfshark,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          transform: data => (Array.isArray(data) ? data : []).map(s => ({
            hostname: s.connectionName,
            country: s.country,
            city: s.location,
            region: s.region,
            load: typeof s.load === 'number' ? s.load : undefined,
          })),
        });
      });
      return res.ok ? res.value : null;
    },
    matchServer(list, candidates) {
      return matchBy(list, candidates, ['hostname', 'city']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'surfshark',
        serverName: matched.hostname,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
        load: matched.load,
        extra: surfsharkExpiryRow(),
      });
    },
  },

  protonvpn: {
    async fetchServerList() {
      if (!(getConfigValue('PROTONVPN_USER') && getConfigValue('PROTONVPN_PASSWORD'))) return null;
      const res = await guardedCall('protonvpn', '', async () => {
        const auth = await tokenCache.get('protonvpn', protonLogin, PROTON_TOKEN_TTL_MS);
        if (!auth) return null; // negative-cached login failure
        return fetchJson(`${PROTON_API}/vpn/v2/logicals`, {
          ttlMs: PROVIDER_TTL_MS.protonvpn,
          headers: {
            ...PROTON_HEADERS,
            Authorization: `Bearer ${auth.token}`,
            ...(auth.uid ? { 'x-pm-uid': auth.uid } : {}),
          },
          transform: data => (data.LogicalServers || []).map(s => ({
            name: s.Name,
            hostname: s.Domain || s.Servers?.[0]?.Domain || null,
            country: s.ExitCountry,
            city: s.City,
            region: s.Region,
            load: typeof s.Load === 'number' ? s.Load : undefined,
          })),
        });
      });
      return res.ok ? res.value : null;
    },
    matchServer(list, candidates) {
      return matchBy(list, candidates, ['name', 'hostname']);
    },
    buildCard(list, matched) {
      if (!matched) return null;
      return cleanCard({
        provider: 'protonvpn',
        serverName: matched.name || matched.hostname,
        location: [matched.country, matched.city].filter(Boolean).join(', '),
        load: matched.load,
      });
    },
  },
};

// Gluetun reports PIA as "private internet access"; adapter keys use short names.
providerIntegrations['private internet access'] = providerIntegrations.pia;

module.exports = { providerIntegrations };
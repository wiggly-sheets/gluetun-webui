/* Gluetun Web UI - servers.js */
// Per-instance VPN server dropdown and the settings write behind it.

// Backoff after a failed provider server-list fetch, keyed by instance+provider+vpn.
const serversRetryAt = new Map();

function populateServerSelect(select, servers, vpnType) {
  select.innerHTML = '<option value="">Auto (best)</option>';
  const seen = new Set();
  const byCountry = new Map();
  for (const entry of servers) {
    if (!entry?.server_name) continue;
    if (vpnType && entry.vpn !== vpnType) continue;
    if (seen.has(entry.server_name)) continue;
    seen.add(entry.server_name);
    if (!byCountry.has(entry.country)) byCountry.set(entry.country, []);
    byCountry.get(entry.country).push(entry.server_name);
  }
  for (const [country, names] of byCountry) {
    const group = document.createElement('optgroup');
    group.label = country || 'Other';
    names.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      group.appendChild(opt);
    });
    select.appendChild(group);
  }
}

// --- Update the server dropdown for an instance's provider (fetched once per provider) ---
function applyServerValue(select, name) {
  if (document.activeElement === select) return;
  if (name && !Array.from(select.options).some(o => o.value === name)) {
    select.add(new Option(name, name));
  }
  select.value = name;
}

function updateServerSelect(id, s, ip = null) {
  const select = document.getElementById(`i${id}-server-select`);
  if (!select) return;
  const provider = s?.provider?.name ?? '';
  const vpnType = s?.provider?.server_selection?.vpn ?? '';
  const currentName = s?.provider?.server_selection?.names?.[0]
    ?? s?.provider?.server_selection?.hostnames?.[0]
    ?? ip?.hostname
    ?? '';
  if (!provider) {
    delete select.dataset.provider;
    delete select.dataset.vpn;
    select.innerHTML = '<option value="">Auto (best)</option>';
    select.disabled = true;
    return;
  }
  if (select.dataset.provider !== provider || select.dataset.vpn !== vpnType) {
    const retryKey = `${id}:${provider}:${vpnType}`;
    if ((serversRetryAt.get(retryKey) || 0) > Date.now()) return;
    select.disabled = true;
    select.dataset.provider = provider;
    select.dataset.vpn = vpnType;
    fetch(`/api/${id}/servers?provider=${encodeURIComponent(provider)}`)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (!data.ok) throw new Error(data.error ?? 'Unknown error');
        serversRetryAt.delete(retryKey);
        populateServerSelect(select, data.data, vpnType);
        select.disabled = false;
        applyServerValue(select, currentName);
      })
      .catch(err => {
        console.error(`[servers][${id}]`, err.message);
        serversRetryAt.set(retryKey, Date.now() + 60000);
        delete select.dataset.provider;
        delete select.dataset.vpn;
        select.innerHTML = '<option value="">Auto (best)</option>';
        select.disabled = true;
      });
  } else {
    applyServerValue(select, currentName);
  }
}

async function updateServerForInstance(instanceId, newServer) {
  const body = { provider: { server_selection: { names: newServer ? [newServer] : [] } } };
  try {
    const res = await fetch(`/api/${instanceId}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const msg = await res.json().catch(() => null);
      throw new Error(msg?.error ?? `HTTP ${res.status}`);
    }
    showToast(newServer ? `Switching to ${newServer}…` : 'Auto-selecting best server…', 'success');
  } catch (err) {
    console.error('[updateServer]', err.message);
    showToast(`Failed: ${err.message}`, 'error');
  }
}
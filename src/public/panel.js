/* Gluetun Web UI - panel.js */
// Health panels: apply a health payload to an instance's cards, fetch, poll, VPN actions.

// ---- Update a panel with health data ----

function updatePanel(inst, health) {
  const id = inst.id;
  const d  = health.vpnStatus?.ok ? health.vpnStatus.data : null;
  const s  = health.vpnSettings?.ok ? health.vpnSettings.data : null;
  const ip = health.publicIp?.ok ? health.publicIp.data : null;

  const state = !health.vpnStatus?.ok ? 'unknown'
    : d?.status === 'running' ? 'connected'
    : d?.status === 'stopped' ? 'paused'
    : 'disconnected';

  const banner = document.getElementById(`i${id}-banner`);
  if (banner) banner.className = `status-banner ${state}`;

  const primaryIp   = ip?.public_ip ?? ip?.ip ?? ip?.IP ?? '';
  const secondaryIp = health.publicIpv6?.ok ? (health.publicIpv6.data?.ipv6 || '') : '';
  const displayMode = inst.ipDisplayMode || 'auto';
  const showSecondary = displayMode === 'dual' || (displayMode === 'auto' && !!secondaryIp);
  const primaryDisplay = showSecondary ? primaryIp : (primaryIp || secondaryIp);

  const pubIpStr = primaryIp || '';
  let sub = '';
  if      (state === 'connected')    sub = pubIpStr ? `Public IP: ${pubIpStr}` : 'Tunnel is up';
  else if (state === 'paused')       sub = pubIpStr ? `Gluetun active – exit IP: ${pubIpStr}` : 'Gluetun active – VPN process stopped';
  else if (state === 'disconnected') sub = 'Tunnel is down – traffic may be unprotected';
  else                               sub = 'Could not reach Gluetun control API';
  if (secondaryIp) sub += ` · ${secondaryIp}`;

  const title = state === 'connected' ? 'VPN Connected'
    : state === 'paused' ? 'VPN Paused'
    : state === 'disconnected' ? 'VPN Disconnected'
    : 'Status Unknown';
  setEl(`i${id}-banner-title`, title);
  setEl(`i${id}-banner-sub`, sub);

  const ctx = { state, d, s, ip, health, primaryIp, primaryDisplay, secondaryIp, showSecondary };
  Object.values(CARD_MODULES).forEach(m => m.update?.(id, ctx));
}

function updatePanelError(inst) {
  const id = inst.id;
  const banner = document.getElementById(`i${id}-banner`);
  if (banner) banner.className = 'status-banner unknown';
  setEl(`i${id}-banner-title`, 'Status Unknown');
  setEl(`i${id}-banner-sub`, 'Could not reach Gluetun control API');
  Object.values(CARD_MODULES).forEach(m => m.clear?.(id));
}

// ---- API ----

async function fetchHealth(instanceId) {
  const res = await fetch(`/api/${instanceId}/health`);
  if (res.status === 401) { showLogin(); showLoginError('Session expired, please sign in again.'); throw new Error('Unauthorized'); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---- Poll all instances in parallel ----

async function pollAll() {
  if (isPolling || !authorized) return;
  isPolling = true;
  const refreshBtn = $('refresh-btn');
  refreshBtn.textContent = '';
  const spin = document.createElement('span');
  spin.className = 'spin';
  spin.textContent = '\u21bb';
  refreshBtn.appendChild(spin);
  refreshBtn.appendChild(document.createTextNode(' Refresh'));
  refreshBtn.disabled = true;

  await Promise.allSettled(instances.map(async inst => {
    try {
      const t0 = performance.now();
      const health = await fetchHealth(inst.id);
      const latencyMs = Math.round(performance.now() - t0);
      if (latencyChartEnabled) pushLatencyFor(inst.id, latencyMs);
      updatePanel(inst, health);
    } catch (err) {
      console.error(`[poll][${inst.id}]`, err);
      if (latencyChartEnabled) pushLatencyFor(inst.id, null);
      updatePanelError(inst);
      // updatePanelError blanks the latency chart via its clear(); repaint so the
      // failed poll shows up as a gap instead of the chart disappearing.
      if (latencyChartEnabled) renderLatencyChartFor(inst.id);
    }
  }));

  setEl('last-updated', `Updated ${new Date().toLocaleTimeString()}`);
  refreshBtn.textContent = '\u21bb Refresh';
  refreshBtn.disabled = false;
  isPolling = false;
}

// ---- VPN actions ----

async function vpnAction(instanceId, action) {
  const inst  = instances.find(i => i.id === instanceId);
  const name  = inst?.name ?? instanceId;
  const label = action === 'start' ? 'Starting' : 'Stopping';
  showToast(`${label} ${name}…`, 'info', 5000);
  try {
    const res  = await fetch(`/api/${instanceId}/vpn/${action}`, { method: 'PUT' });
    if (res.status === 401) { showLogin(); showLoginError('Session expired, please sign in again.'); return; }
    const data = await res.json();
    if (data.ok) {
      showToast(`${name}: VPN ${action} command sent`, 'success');
      clearTimeout(refreshTimer);
      setTimeout(async () => { await pollAll(); scheduleNextPoll(); }, 2000);
    } else {
      showToast(`${name}: ${data.error ?? 'Unknown error'}`, 'error', 5000);
    }
  } catch (err) {
    showToast(`${name}: Request failed: ${err.message}`, 'error', 5000);
  }
}

// ---- Auto refresh ----

function scheduleNextPoll() {
  clearTimeout(refreshTimer);
  if (!authorized) return;
  const interval = parseInt($('refresh-interval').value, 10);
  if (interval > 0) {
    refreshTimer = setTimeout(async () => {
      await pollAll();
      scheduleNextPoll();
    }, interval);
  }
}

function applyAutoRefresh() {
  clearTimeout(refreshTimer);
  scheduleNextPoll();
}
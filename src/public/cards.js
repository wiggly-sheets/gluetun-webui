/* Gluetun Web UI - cards.js */
// Card registry: markup plus the update/clear for every dashboard card. updatePanel and
// updatePanelError drive it as a registry, and layout.js derives wide defaults from the
// wide flag, so adding a card needs no change outside here.

// ---- Dashboard cards ----
// Markup and updates for each card live together, so an element ID cannot drift
// between the template and the code that writes it.
const CARD_MODULES = {
  ip: {
    label: 'Public IP',
    mount: (id, inst) => `
      <div class="card" data-card-id="ip" draggable="false">
        <div class="card-header">
          <span class="card-icon">&#127760;</span>
          <h3>${escHtml(inst.name)}</h3>
        </div>
        <div class="card-body">
          <div class="stat-row">
            <span class="stat-label" id="i${id}-ip-primary-label">Public IP</span>
            <span class="stat-value mono" id="i${id}-ip-address">–</span>
          </div>
          <div class="stat-row secondary-ip-row">
            <span class="stat-label" id="i${id}-ip-secondary-label">Secondary IP</span>
            <span class="stat-value mono" id="i${id}-ip-secondary">–</span>
          </div>
          <div class="stat-row"><span class="stat-label">Country</span><span class="stat-value" id="i${id}-ip-country">–</span></div>
          <div class="stat-row"><span class="stat-label">City</span><span class="stat-value" id="i${id}-ip-city">–</span></div>
          <div class="stat-row"><span class="stat-label">Organisation</span><span class="stat-value" id="i${id}-ip-org">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const { ip, primaryIp, primaryDisplay, secondaryIp, showSecondary } = ctx;
      const secondaryEl = document.getElementById(`i${id}-ip-secondary`);
      const secondaryRow = secondaryEl ? secondaryEl.closest('.stat-row') : null;
      setEl(`i${id}-ip-primary-label`, showSecondary ? ipTypeLabel(primaryIp) : 'Public IP');
      setEl(`i${id}-ip-address`, primaryDisplay || '–');
      if (secondaryRow) secondaryRow.style.display = showSecondary ? 'flex' : 'none';
      if (showSecondary) {
        setEl(`i${id}-ip-secondary-label`, secondaryIp ? ipTypeLabel(secondaryIp) : 'Secondary IP');
        setEl(`i${id}-ip-secondary`, secondaryIp || '–');
      }
      setEl(`i${id}-ip-country`, ip?.country ?? '–');
      setEl(`i${id}-ip-city`, ip?.city ?? '–');
      setEl(`i${id}-ip-org`, ip?.org ?? ip?.organization ?? '–');
    },
    clear: id => {
      setEl(`i${id}-ip-primary-label`, 'Public IP');
      setEl(`i${id}-ip-address`, '–');
      setEl(`i${id}-ip-country`, '–');
      setEl(`i${id}-ip-city`, '–');
      setEl(`i${id}-ip-org`, '–');
      setEl(`i${id}-ip-secondary-label`, 'Secondary IP');
      const secondaryEl = document.getElementById(`i${id}-ip-secondary`);
      const secondaryRow = secondaryEl ? secondaryEl.closest('.stat-row') : null;
      if (secondaryRow) secondaryRow.style.display = 'none';
    },
  },

  vpn: {
    label: 'VPN Connection',
    mount: id => `
      <div class="card" data-card-id="vpn" draggable="false">
        <div class="card-header">
          <span class="card-icon">&#128274;</span>
          <h3>VPN Connection</h3>
        </div>
        <div class="card-body">
          <div class="stat-row"><span class="stat-label">Status</span><span class="stat-value" id="i${id}-vpn-status">–</span></div>
          <div class="stat-row"><span class="stat-label">Provider</span><span class="stat-value" id="i${id}-vpn-provider">–</span></div>
          <div class="stat-row"><span class="stat-label">Server</span><div id="i${id}-server-container" class="server-input-container"><select id="i${id}-server-select" class="server-select" aria-label="VPN server"><option value="">Auto (best)</option></select></div></div>
          <div class="stat-row"><span class="stat-label">Protocol</span><span class="stat-value" id="i${id}-vpn-protocol">–</span></div>
          <div class="stat-row"><span class="stat-label">Country</span><span class="stat-value" id="i${id}-vpn-country">–</span></div>
          <div class="stat-row"><span class="stat-label">City</span><span class="stat-value" id="i${id}-vpn-city">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const { s, d, ip } = ctx;
      setEl(`i${id}-vpn-status`, d?.status ?? '–');
      setEl(`i${id}-vpn-provider`, s?.provider?.name ?? '–');
      setEl(`i${id}-vpn-protocol`, s?.type ?? '–');
      setEl(`i${id}-vpn-country`, ip?.country ?? '–');
      setEl(`i${id}-vpn-city`, ip?.city ?? '–');
      updateServerSelect(id, s, ip);
    },
    clear: id => {
      setEl(`i${id}-vpn-status`, '–');
      setEl(`i${id}-vpn-provider`, '–');
      setEl(`i${id}-vpn-protocol`, '–');
      setEl(`i${id}-vpn-country`, '–');
      setEl(`i${id}-vpn-city`, '–');
      updateServerSelect(id, null);
    },
  },

  port: {
    label: 'Port Forwarding',
    mount: id => `
      <div class="card" data-card-id="port" draggable="false">
        <div class="card-header">
          <span class="card-icon">&#128268;</span>
          <h3>Port Forwarding</h3>
        </div>
        <div class="card-body">
          <div class="stat-row"><span class="stat-label">Forwarded Port</span><span class="stat-value mono" id="i${id}-port-number">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const data = ctx.health.portForwarded?.ok ? ctx.health.portForwarded.data : null;
      const port = data?.port ?? 0;
      const configured = data?.source === 'env';
      setEl(`i${id}-port-number`, port > 0
        ? `${port}${configured ? ' (configured)' : ''}`
        : ctx.health.portForwarded?.ok ? 'Not forwarded' : 'N/A');
    },
    clear: id => setEl(`i${id}-port-number`, 'N/A'),
  },

  dns: {
    label: 'DNS',
    mount: id => `
      <div class="card" data-card-id="dns" draggable="false">
        <div class="card-header">
          <span class="card-icon">&#128225;</span>
          <h3>DNS</h3>
        </div>
        <div class="card-body">
          <div class="stat-row"><span class="stat-label">Status</span><span class="stat-value" id="i${id}-dns-status">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const dns = ctx.health.dnsStatus;
      setEl(`i${id}-dns-status`, dns?.ok ? (dns.data?.status ?? 'OK') : 'Unavailable');
    },
    clear: id => setEl(`i${id}-dns-status`, 'Unavailable'),
  },

  history: {
    label: 'History',
    wide: true,
    mount: id => `
      <div class="card card-wide" data-card-id="history" draggable="false">
        <div class="card-header">
          <span class="card-icon">&#128200;</span>
          <h3>Status History (last 30 polls)</h3>
        </div>
        <div class="card-body">
          <div class="history-track" id="i${id}-history-track"></div>
          <div class="history-legend">
            <span class="dot connected"></span> Connected &nbsp;
            <span class="dot paused"></span> Paused &nbsp;
            <span class="dot disconnected"></span> Disconnected &nbsp;
            <span class="dot unknown"></span> Unknown
          </div>
        </div>
      </div>`,
    update: (id, ctx) => {
      pushHistoryFor(id, ctx.state);
      renderHistoryFor(id);
    },
    clear: id => {
      pushHistoryFor(id, 'unknown');
      renderHistoryFor(id);
    },
  },

  latency: {
    label: 'Latency',
    wide: true,
    mount: id => latencyChartEnabled ? `
      <div class="card card-wide" data-card-id="latency">
        <div class="card-header">
          <span class="card-icon">&#9889;</span>
          <h3>Latency (last 30 polls)</h3>
          <span id="i${id}-latency-stat" class="stat-value" style="margin-left:auto;font-size:0.9rem">–</span>
        </div>
        <div class="card-body">
          <div class="latency-chart-wrapper">
            <div class="latency-chart" id="i${id}-latency-chart"></div>
          </div>
          <div class="history-legend">
            <span class="dot latency-good"></span> <150ms &nbsp;
            <span class="dot latency-warn"></span> 150–400ms &nbsp;
            <span class="dot latency-bad"></span> >400ms &nbsp;
            <span class="dot unknown"></span> Failed
          </div>
        </div>
      </div>` : '',
    // Polls are recorded by pollAll; this only (re)paints from latencyHistory.
    update: id => {
      if (latencyChartEnabled) renderLatencyChartFor(id);
    },
    clear: id => {
      const container = document.getElementById(`i${id}-latency-chart`);
      if (container) container.innerHTML = '';
      const statEl = document.getElementById(`i${id}-latency-stat`);
      if (statEl) { statEl.textContent = '–'; statEl.style.color = ''; }
    },
  },

  airvpn: {
    label: 'AirVPN Account',
    wide: true,
    mount: id => `
      <div class="card card-wide airvpn-card" data-card-id="airvpn" id="i${id}-airvpn-card">
        <div class="card-header">
          <span class="card-icon">&#127758;</span>
          <h3>AirVPN Account</h3>
          <span id="i${id}-airvpn-server-name" class="badge ok"></span>
        </div>
        <div class="card-body">
          <div class="stat-row"><span class="stat-label">Device</span><span class="stat-value" id="i${id}-airvpn-device">–</span></div>
          <div class="stat-row"><span class="stat-label">Health</span><span class="stat-value" id="i${id}-airvpn-health">–</span></div>
          <div class="stat-row"><span class="stat-label">Load</span><span class="stat-value" id="i${id}-airvpn-load">–</span></div>
          <div class="stat-row"><span class="stat-label">Bandwidth</span><span class="stat-value mono" id="i${id}-airvpn-bw">–</span></div>
          <div class="stat-row"><span class="stat-label">Users</span><span class="stat-value" id="i${id}-airvpn-users">–</span></div>
          <div class="stat-row"><span class="stat-label">Location</span><span class="stat-value" id="i${id}-airvpn-location">–</span></div>
          <div class="stat-row"><span class="stat-label">Transferred</span><span class="stat-value mono" id="i${id}-airvpn-transfer">–</span></div>
          <div class="stat-row"><span class="stat-label">Speed</span><span class="stat-value mono" id="i${id}-airvpn-speed">–</span></div>
          <div class="stat-row"><span class="stat-label">Connected</span><span class="stat-value" id="i${id}-airvpn-connected">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const { airVpnServer, airVpnUserInfo } = ctx.health;
      const card = document.getElementById(`i${id}-airvpn-card`);
      if (!card) return;
      if (!airVpnServer?.ok || airVpnServer?.data == null) {
        card.classList.remove('visible');
        return;
      }
      card.classList.add('visible');
      const s = airVpnServer.data;
      setEl(`i${id}-airvpn-server-name`, s.public_name || '–');
      setEl(`i${id}-airvpn-health`, s.health === 'ok' ? 'OK' : (s.warning || s.health || '–'));
      setEl(`i${id}-airvpn-load`, s.currentload !== undefined ? `${s.currentload}%` : '–');
      setEl(`i${id}-airvpn-bw`, s.bw !== undefined && s.bw_max !== undefined ? `${s.bw}/${s.bw_max} Mbps` : '–');
      setEl(`i${id}-airvpn-users`, s.users !== undefined ? String(s.users) : '–');
      const loc = [s.location, s.country_name].filter(Boolean).join(', ');
      setEl(`i${id}-airvpn-location`, loc || '–');
      const nameBadge = document.getElementById(`i${id}-airvpn-server-name`);
      if (nameBadge) nameBadge.className = s.health === 'ok' ? 'badge ok' : 'badge warn';

      const conn = airVpnUserInfo?.ok ? airVpnUserInfo.data?.connection : null;
      setEl(`i${id}-airvpn-device`, conn?.device_name || '–');
      if (conn) {
        const read = conn.bytes_read || 0;
        const write = conn.bytes_write || 0;
        setEl(`i${id}-airvpn-transfer`, `${formatBytes(read)} ↑ / ${formatBytes(write)} ↓`);
        const spdR = conn.speed_read || 0;
        const spdW = conn.speed_write || 0;
        setEl(`i${id}-airvpn-speed`, `${formatBytes(spdR)}/s ↑ / ${formatBytes(spdW)}/s ↓`);
        setEl(`i${id}-airvpn-connected`, conn.connected_since_date || '–');
      } else {
        setEl(`i${id}-airvpn-transfer`, '–');
        setEl(`i${id}-airvpn-speed`, '–');
        setEl(`i${id}-airvpn-connected`, '–');
      }
    },
    clear: id => document.getElementById(`i${id}-airvpn-card`)?.classList.remove('visible'),
  },

  provider: {
    label: 'Provider Server',
    wide: true,
    mount: id => `
      <div class="card card-wide provider-card" data-card-id="provider" id="i${id}-provider-card">
        <div class="card-header">
          <span class="card-icon">&#127760;</span>
          <h3>Provider Server</h3>
          <span id="i${id}-provider-server-name" class="badge ok"></span>
        </div>
        <div class="card-body" id="i${id}-provider-body">
          <div class="stat-row"><span class="stat-label">Location</span><span class="stat-value" id="i${id}-provider-location">–</span></div>
          <div class="stat-row"><span class="stat-label">Load</span><span class="stat-value" id="i${id}-provider-load">–</span></div>
        </div>
      </div>`,
    update: (id, ctx) => {
      const providerData = ctx.health.providerData;
      const card = document.getElementById(`i${id}-provider-card`);
      if (!card) return;
      if (!providerData?.ok || providerData.data == null) {
        card.classList.remove('visible');
        return;
      }
      card.classList.add('visible');
      const d = providerData.data;
      setEl(`i${id}-provider-server-name`, d.serverName || '–');
      setEl(`i${id}-provider-location`, d.location || '–');
      setEl(`i${id}-provider-load`, typeof d.load === 'number' ? `${d.load}%` : '–');
      const body = document.getElementById(`i${id}-provider-body`);
      body?.querySelectorAll('.provider-extra').forEach(el => el.remove());
      (d.extra || []).forEach(row => {
        const div = document.createElement('div');
        div.className = 'stat-row provider-extra';
        const label = document.createElement('span');
        label.className = 'stat-label';
        label.textContent = row.label;
        const value = document.createElement('span');
        value.className = 'stat-value';
        value.textContent = row.value ?? '–';
        div.append(label, value);
        body.appendChild(div);
      });
    },
    clear: id => document.getElementById(`i${id}-provider-card`)?.classList.remove('visible'),
  },

  otherSessions: {
    label: 'Other Sessions',
    wide: true,
    mount: id => `
      <div class="card card-wide other-sessions-card" data-card-id="otherSessions" id="i${id}-other-sessions-card">
        <div class="card-header">
          <span class="card-icon">&#128241;</span>
          <h3>Other AirVPN Sessions</h3>
          <span id="i${id}-other-sessions-count" class="badge warn"></span>
        </div>
        <div class="card-body" id="i${id}-other-sessions-body"></div>
      </div>`,
    update: (id, ctx) => {
      const card = document.getElementById(`i${id}-other-sessions-card`);
      const body = document.getElementById(`i${id}-other-sessions-body`);
      if (!card || !body) return;
      const sessions = Array.isArray(ctx.health.airVpnSessions) ? ctx.health.airVpnSessions : [];
      if (sessions.length === 0) {
        card.classList.remove('visible');
        return;
      }
      card.classList.add('visible');
      setEl(`i${id}-other-sessions-count`, String(sessions.length));
      body.innerHTML = sessions.map(session => {
        const location = [session.server_location, session.server_country].filter(Boolean).join(', ');
        const read = formatBytes(session.bytes_read || 0);
        const write = formatBytes(session.bytes_write || 0);
        const speed = `${formatBytes(session.speed_read || 0)}/s ↑ / ${formatBytes(session.speed_write || 0)}/s ↓`;
        const health = session.server_health === 'ok' ? 'OK' : (session.server_warning || session.server_health || '–');
        const load = session.server_load !== undefined ? `${session.server_load}%` : '–';
        const bw = session.server_bw !== undefined && session.server_bw_max !== undefined
          ? `${session.server_bw}/${session.server_bw_max} Mbps` : '–';
        const users = session.server_users !== undefined ? String(session.server_users) : '–';
        return `
          <div class="session-row">
            <div class="session-head">
              <span class="session-device">${escHtml(session.device_name || 'Unknown device')}</span>
              <span class="badge ${session.server_health === 'ok' ? 'ok' : 'warn'}">${escHtml(session.server_name || '–')}</span>
            </div>
            <div class="stat-row"><span class="stat-label">Health</span><span class="stat-value">${escHtml(health)}</span></div>
            <div class="stat-row"><span class="stat-label">Load</span><span class="stat-value">${load}</span></div>
            <div class="stat-row"><span class="stat-label">Bandwidth</span><span class="stat-value mono">${bw}</span></div>
            <div class="stat-row"><span class="stat-label">Users</span><span class="stat-value">${users}</span></div>
            <div class="stat-row"><span class="stat-label">Location</span><span class="stat-value">${escHtml(location || '–')}</span></div>
            <div class="stat-row"><span class="stat-label">Exit IP</span><span class="stat-value mono">${escHtml(session.exit_ip || '–')}</span></div>
            <div class="stat-row"><span class="stat-label">Transferred</span><span class="stat-value mono">${read} ↑ / ${write} ↓</span></div>
            <div class="stat-row"><span class="stat-label">Speed</span><span class="stat-value mono">${speed}</span></div>
            <div class="stat-row"><span class="stat-label">Connected</span><span class="stat-value">${escHtml(session.connected_since_date || '–')}</span></div>
          </div>`;
      }).join('');
    },
    clear: id => document.getElementById(`i${id}-other-sessions-card`)?.classList.remove('visible'),
  },
};

// Rendered/default card order is CARD_MODULES key order (provider before
// otherSessions): layout.js used it for the default layout, visibility panel, and
// applyLayout DOM order. Deriving it here means a card added to CARD_MODULES mounts.
const CARD_ORDER = Object.keys(CARD_MODULES);

function cardMarkup(id, inst) {
  return CARD_ORDER.map(cid => {
    const m = CARD_MODULES[cid];
    return m && m.mount ? m.mount(id, inst) : '';
  }).join('');
}

function buildDashboardGroup(inst) {
  const id = String(inst.id);
  if (!/^\d+$/.test(id)) return document.createDocumentFragment();
  const group = document.createElement('div');
  group.className = 'dashboard-group';
  group.id = `dashboard-${id}`;
  group.innerHTML = `
    <div class="status-banner unknown" id="i${id}-banner">
      <div class="banner-icon">&#9679;</div>
      <div class="banner-text">
        <span id="i${id}-banner-title">Checking VPN status…</span>
        <span id="i${id}-banner-sub" class="muted"></span>
      </div>
      <div class="banner-actions">
        <button id="i${id}-btn-start" type="button" class="btn-success">&#9654; Start</button>
        <button id="i${id}-btn-stop" type="button" class="btn-danger">&#9209; Stop</button>
      </div>
    </div>
    <div class="dashboard-grid" id="i${id}-grid">${cardMarkup(id, inst)}</div>
  `;
  group.querySelector(`#i${id}-btn-start`).addEventListener('click', () => vpnAction(id, 'start'));
  group.querySelector(`#i${id}-btn-stop`).addEventListener('click', () => vpnAction(id, 'stop'));
  const serverSelect = group.querySelector(`#i${id}-server-select`);
  serverSelect.addEventListener('change', () => {
    updateServerForInstance(id, serverSelect.value);
  });
  return group;
}

function renderAllDashboards() {
  const container = $('dashboards-container');
  container.innerHTML = '';
  // CSS keeps this at one column on narrow screens; the inline value only sets the desktop count.
  container.style.setProperty('--dash-cols', Math.min(instances.length, 4) || 1);
  instances.forEach(inst => {
    container.appendChild(buildDashboardGroup(inst));
    applyLayout(inst.id);
    renderHistoryFor(inst.id);
    if (latencyChartEnabled) renderLatencyChartFor(inst.id);
  });
}
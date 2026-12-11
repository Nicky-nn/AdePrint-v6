const STORAGE_KEY = 'adeprint_admin_secret';

function getSecret() {
  return localStorage.getItem(STORAGE_KEY) || 'dev-admin-secret';
}

function showToast(msg, isErr = false) {
  const el = document.getElementById('global-toast');
  el.textContent = msg;
  el.className = isErr ? 'toast err' : 'toast';
  setTimeout(() => { el.className = 'toast hidden'; }, 5000);
}

async function adminAPI(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'X-Admin-Secret': getSecret(),
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadOverview() {
  try {
    const data = await adminAPI('/api/admin/overview');
    document.getElementById('kpi-branches').textContent = data.summary.total_branches;
    document.getElementById('kpi-online').textContent = data.summary.online_branches;
    document.getElementById('kpi-devices').textContent = data.summary.total_devices;
    document.getElementById('kpi-printers').textContent = data.summary.total_printers;
    document.getElementById('kpi-ram').textContent = `${data.summary.rss_mb} MB`;
    renderBranches(data.branches || []);
  } catch (err) {
    document.getElementById('branches-list').innerHTML =
      `<div class="empty">Error cargando consola: ${escapeHtml(err.message)}. Verifica tu Admin Secret.</div>`;
  }
}

function renderBranches(branches) {
  const container = document.getElementById('branches-list');
  if (!branches.length) {
    container.innerHTML = '<div class="empty">No hay sucursales registradas todavía.</div>';
    return;
  }

  container.innerHTML = branches.map((item) => {
    const b = item.branch;
    const devices = item.devices || [];
    const printers = item.printers || [];
    const isOnline = item.ws_online;
    const isActive = b.license_status === 'active';

    const validStr = b.license_valid_until > 0
      ? new Date(b.license_valid_until * 1000).toLocaleDateString()
      : 'Sin activar';

    const lanStr = b.lan_ip ? `${b.lan_ip}:${b.lan_port || 7777}` : 'No reportada';

    const printersHTML = printers.length
      ? printers.map((p) => `
        <div class="item-row">
          <div><strong>${escapeHtml(p.alias)}</strong> <code>${escapeHtml(p.driver_type)}</code></div>
          <div class="badges">
            <span class="badge ${p.status === 'online' ? 'ok' : (p.status === 'no_paper' || p.status === 'cover_open' ? 'warn' : 'err')}">${escapeHtml(p.status)}</span>
            ${isOnline ? `<button class="btn secondary small" onclick="testCloudPrint('${escapeAttr(b.id)}','${escapeAttr(p.alias)}')">Test Nube</button>` : ''}
          </div>
        </div>`).join('')
      : '<div class="muted small">Sin impresoras reportadas</div>';

    const devicesHTML = devices.length
      ? devices.map((d) => `
        <div class="item-row">
          <div><strong>${escapeHtml(d.name)}</strong> (${escapeHtml(d.device_type)})</div>
          <button class="btn danger small" onclick="revokeDevice('${escapeAttr(b.id)}','${escapeAttr(d.id)}')">Revocar</button>
        </div>`).join('')
      : '<div class="muted small">Sin clientes vinculados</div>';

    return `
      <div class="branch-card">
        <div class="branch-head">
          <div>
            <div class="branch-title">${escapeHtml(b.name)} <code>${escapeHtml(b.id)}</code></div>
            <div class="branch-meta">
              API Key: <code>${escapeHtml(b.api_key)}</code>
              <button class="btn ghost small" onclick="copyText('${escapeAttr(b.api_key)}')">Copiar</button><br/>
              IP LAN Padre: <code>${escapeHtml(lanStr)}</code>
              · Machine ID: <code>${escapeHtml(b.machine_id || '—')}</code>
              · Licencia hasta: <strong>${escapeHtml(validStr)}</strong>
            </div>
          </div>
          <div class="badges">
            <span class="badge ${isOnline ? 'ok' : 'err'}">${isOnline ? 'WS Online' : 'Offline'}</span>
            <span class="badge ${isActive ? 'ok' : 'err'}">${escapeHtml(b.license_status)}</span>
            <span class="badge">Clientes: ${devices.length} / ${b.max_devices}</span>
            <button class="btn ${isActive ? 'danger' : 'primary'} small" onclick="toggleBranchStatus('${escapeAttr(b.id)}','${isActive ? 'suspended' : 'active'}')">
              ${isActive ? 'Suspender' : 'Reactivar'}
            </button>
          </div>
        </div>
        <div class="sub-grid">
          <div class="sub-box">
            <h3>Impresoras reportadas (${printers.length})</h3>
            <div class="pill-list">${printersHTML}</div>
          </div>
          <div class="sub-box">
            <h3>Dispositivos / Clientes (${devices.length}/${b.max_devices})</h3>
            <div class="pill-list">${devicesHTML}</div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

window.copyText = async (txt) => {
  try {
    await navigator.clipboard.writeText(txt);
    showToast('API Key copiada al portapapeles.');
  } catch {
    showToast(`API Key: ${txt}`);
  }
};

window.toggleBranchStatus = async (branchId, newStatus) => {
  try {
    await adminAPI(`/api/admin/branches/${encodeURIComponent(branchId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ license_status: newStatus }),
    });
    showToast(`Sucursal ${branchId} actualizada a ${newStatus}.`);
    loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.revokeDevice = async (branchId, devId) => {
  try {
    await adminAPI(`/api/admin/branches/${encodeURIComponent(branchId)}/devices/${encodeURIComponent(devId)}`, {
      method: 'DELETE',
    });
    showToast('Dispositivo revocado.');
    loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.testCloudPrint = async (branchId, alias) => {
  try {
    const res = await adminAPI(`/api/admin/branches/${encodeURIComponent(branchId)}/test-print`, {
      method: 'POST',
      body: JSON.stringify({ printer_alias: alias }),
    });
    showToast(`Orden enviada por túnel WS (${alias}): ${res.status}`);
  } catch (err) {
    showToast(err.message, true);
  }
};

document.getElementById('auth-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const val = document.getElementById('admin-secret').value.trim();
  if (val) localStorage.setItem(STORAGE_KEY, val);
  loadOverview();
});

document.getElementById('branch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const created = await adminAPI('/api/admin/branches', {
      method: 'POST',
      body: JSON.stringify({
        id: document.getElementById('b-id').value.trim(),
        name: document.getElementById('b-name').value.trim(),
        max_devices: Number(document.getElementById('b-max').value) || 5,
        api_key: document.getElementById('b-key').value.trim(),
      }),
    });
    showToast(`Sucursal creada: ${created.name} — API Key: ${created.api_key}`);
    e.target.reset();
    document.getElementById('b-max').value = 5;
    loadOverview();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById('refresh-btn').addEventListener('click', loadOverview);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

document.getElementById('admin-secret').value = getSecret();
loadOverview();
setInterval(loadOverview, 5000);

const endpointUrl = `${location.origin}/print`;
document.getElementById('endpoint-url').textContent = endpointUrl;

let authMode = 'login'; // 'setup' | 'login'
let pollTimer = null;
let myToken = '';
let serverDocLang = 'js';
let serverSnippets = {};

document.querySelectorAll('#server-lang-tabs .lang-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    serverDocLang = btn.dataset.lang;
    document.querySelectorAll('#server-lang-tabs .lang-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const el = document.getElementById('server-api-example');
    if (el && serverSnippets[serverDocLang]) el.textContent = serverSnippets[serverDocLang];
  });
});

function showToast(text, isErr = false) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.className = isErr ? 'toast err' : 'toast';
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.className = 'toast hidden'; }, 3600);
}

function showAuthScreen(mode) {
  authMode = mode;
  clearInterval(pollTimer);
  pollTimer = null;
  document.getElementById('dashboard-screen').classList.add('hidden');
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('auth-err').classList.add('hidden');
  document.getElementById('auth-password').value = '';
  document.getElementById('auth-confirm').value = '';

  const confirmWrap = document.getElementById('confirm-wrap');
  if (mode === 'setup') {
    document.getElementById('auth-title').textContent = 'Configuración inicial';
    document.getElementById('auth-sub').textContent = 'Creá la cuenta principal de administración.';
    document.getElementById('auth-submit').textContent = 'Continuar';
    confirmWrap.classList.remove('hidden');
    document.getElementById('auth-confirm').required = true;
  } else {
    document.getElementById('auth-title').textContent = 'Iniciar sesión';
    document.getElementById('auth-sub').textContent = 'Ingresá tu correo y contraseña.';
    document.getElementById('auth-submit').textContent = 'Entrar';
    confirmWrap.classList.add('hidden');
    document.getElementById('auth-confirm').required = false;
  }
}

function showDashboard(email) {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('dashboard-screen').classList.remove('hidden');
  if (email) document.getElementById('owner-email-pill').textContent = email;
  loadLive();
  if (!pollTimer) {
    pollTimer = setInterval(loadLive, 2500);
  }
}

async function initAuth() {
  try {
    const res = await fetch('/api/auth/status');
    const data = await res.json();
    if (!data.configured) {
      showAuthScreen('setup');
    } else if (!data.authenticated) {
      showAuthScreen('login');
    } else {
      showDashboard(data.email);
    }
  } catch (err) {
    console.error(err);
  }
}

document.getElementById('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('auth-err');
  errEl.classList.add('hidden');

  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (authMode === 'setup') {
    const confirm = document.getElementById('auth-confirm').value;
    if (password !== confirm) {
      errEl.textContent = 'Las contraseñas no coinciden';
      errEl.classList.remove('hidden');
      return;
    }
  }

  const endpoint = authMode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Error de autenticación';
      errEl.classList.remove('hidden');
      return;
    }
    showToast(authMode === 'setup' ? 'Cuenta configurada' : 'Sesión iniciada');
    showDashboard(data.email);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showAuthScreen('login');
});

document.getElementById('copy-endpoint-btn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(endpointUrl);
    showToast(`Copiado: ${endpointUrl}`);
  } catch {
    showToast(endpointUrl);
  }
});

document.getElementById('copy-my-token-btn').addEventListener('click', async () => {
  if (!myToken) return;
  try {
    await navigator.clipboard.writeText(myToken);
    showToast('Tu token fue copiado');
  } catch {
    showToast('No se pudo copiar');
  }
});

document.getElementById('copy-server-api-btn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById('server-api-example').textContent);
    showToast('Ejemplo API copiado');
  } catch {}
});

document.getElementById('quick-print-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const agentId = document.getElementById('qp-agent').value;
  const raw = document.getElementById('qp-input').value.trim();
  const btn = document.getElementById('qp-btn');
  if (!raw) return;

  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    const isURL = raw.startsWith('http://') || raw.startsWith('https://');
    const body = isURL ? { url: raw } : { payload: raw + '\n' };
    if (agentId) body.agent_id = agentId;

    const res = await fetch('/api/test-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al imprimir');
    document.getElementById('qp-input').value = '';
    showToast(`Enviado (${data.status})`);
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Imprimir';
  }
});

// User Creation Modal
const userModal = document.getElementById('user-modal');
function openUserModal() {
  document.getElementById('user-form').reset();
  userModal.classList.remove('hidden');
  setTimeout(() => document.getElementById('u-name').focus(), 40);
}
function closeUserModal() {
  userModal.classList.add('hidden');
}
document.getElementById('open-user-modal-btn').addEventListener('click', openUserModal);
document.getElementById('close-user-modal').addEventListener('click', closeUserModal);
document.getElementById('cancel-user-modal').addEventListener('click', closeUserModal);
userModal.addEventListener('click', (e) => { if (e.target === userModal) closeUserModal(); });

document.getElementById('user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('u-name').value.trim(),
        email: document.getElementById('u-email').value.trim(),
        password: document.getElementById('u-password').value,
        max_devices: Number(document.getElementById('u-devices').value) || 3,
        max_printers: Number(document.getElementById('u-printers').value) || 5,
        valid_days: Number(document.getElementById('u-days').value) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error');
    closeUserModal();
    try { await navigator.clipboard.writeText(data.token); } catch {}
    showToast(`Usuario "${data.name}" creado (token copiado)`);
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  }
});

window.copyUserToken = async (tok) => {
  try {
    await navigator.clipboard.writeText(tok);
    showToast('Token copiado al portapapeles');
  } catch {
    showToast('No se pudo copiar');
  }
};

window.toggleUser = async (id, nextActive) => {
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: nextActive }),
    });
    if (!res.ok) throw new Error('Error al actualizar estado');
    showToast(nextActive ? 'Usuario reactivado' : 'Usuario suspendido');
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.regenUserToken = async (id) => {
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(id)}/regenerate-token`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error');
    try { await navigator.clipboard.writeText(data.token); } catch {}
    showToast('Token regenerado y copiado');
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.deleteUser = async (id) => {
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Error al eliminar');
    showToast('Usuario eliminado');
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  }
};

window.copyAgentId = async (id) => {
  try {
    await navigator.clipboard.writeText(id);
    showToast(`agent_id copiado: ${id}`);
  } catch {
    showToast(id);
  }
};

window.testAgentPrint = async (agentId) => {
  try {
    const res = await fetch('/api/test-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error');
    showToast(`Prueba enviada a ${agentId} (${data.status})`);
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  }
};

function dotClass(st) {
  if (st === 'online' || st === 'printed') return 'ok';
  if (st === 'sending' || st === 'queued') return 'warn';
  return 'err';
}

function statusLabel(st) {
  const m = {
    sending: 'Enviando al agente...',
    queued: 'En cola',
    printed: 'Impreso',
    already_printed: 'Duplicado',
    expired: 'Expirado',
    error: 'Error',
    online: 'En línea',
    offline: 'Offline',
    no_paper: 'Sin papel',
    cover_open: 'Tapa abierta',
  };
  return m[st] || st || '—';
}

async function loadLive() {
  try {
    const res = await fetch('/api/live');
    if (res.status === 401) {
      showAuthScreen('login');
      return;
    }
    const data = await res.json();

    const isOwner = data.role === 'owner';
    document.getElementById('top-ram').classList.toggle('hidden', !isOwner);
    document.getElementById('top-ram').textContent = `${data.rss_mb} MB`;
    document.getElementById('users-section').classList.toggle('hidden', !isOwner);
    document.getElementById('client-account-card').classList.toggle('hidden', isOwner);

    if (data.owner_email) {
      document.getElementById('owner-email-pill').textContent = isOwner ? data.owner_email : `${data.user_name || data.owner_email}`;
    }

    if (!isOwner && data.me) {
      myToken = data.me.token || '';
      document.getElementById('client-name').textContent = `${data.me.name} (${data.me.email})`;
      document.getElementById('client-quotas').textContent = `Plan: hasta ${data.me.max_devices} equipos · ${data.me.max_printers} impresoras`;
      document.getElementById('client-token-preview').textContent = myToken;
    }

    // Render 12h Chart & KPIs
    const stats = data.stats || { hourly: [], printed: 0, lan: 0, cloud: 0 };
    document.getElementById('kpi-printed').textContent = String(stats.printed || 0);
    document.getElementById('kpi-lan').textContent = String(stats.lan || 0);
    document.getElementById('kpi-cloud').textContent = String(stats.cloud || 0);
    const hourly = stats.hourly || [];
    const maxCount = Math.max(1, ...hourly.map((h) => h.count));
    document.getElementById('hourly-chart').innerHTML = hourly.map((h) => {
      const pct = h.count > 0 ? Math.max(8, Math.round((h.count / maxCount) * 100)) : 0;
      return `
        <div class="bar-col" title="${h.label}: ${h.count} impresiones">
          <span class="bar-val">${h.count > 0 ? h.count : ''}</span>
          <div class="bar-track"><div class="bar-fill" style="height:${pct}%"></div></div>
          <span class="bar-lbl">${escapeHtml(h.label)}</span>
        </div>
      `;
    }).join('');

    const topPill = document.getElementById('top-agent-pill');
    const topDot = document.getElementById('top-agent-dot');
    const topText = document.getElementById('top-agent-text');
    const hubDot = document.getElementById('hub-dot');
    const hubText = document.getElementById('hub-state-text');
    const incTitle = document.getElementById('incoming-title');

    const count = data.agents_online || 0;
    document.getElementById('hub-agents-count').textContent = `${count} agente${count === 1 ? '' : 's'} en línea`;
    document.getElementById('agents-badge').textContent = String(count);

    if (data.sending_count > 0 || data.queued_count > 0) {
      topPill.className = 'pill warn';
      topDot.className = 'dot warn';
      topText.textContent = data.queued_count > 0 ? `En cola (${data.queued_count})` : 'Enviando al agente...';
      hubDot.className = 'dot warn';
      hubText.textContent = 'Mandando al agente';
      incTitle.textContent = `Conectado · ${data.sending_count} enviando${data.queued_count > 0 ? ' · ' + data.queued_count + ' en cola' : ''}`;
    } else if (count > 0) {
      topPill.className = 'pill ok';
      topDot.className = 'dot ok';
      topText.textContent = count === 1 ? '1 agente conectado' : `${count} agentes conectados`;
      hubDot.className = 'dot ok';
      hubText.textContent = 'Conectado';
      incTitle.textContent = 'Listo para imprimir';
    } else {
      topPill.className = 'pill';
      topDot.className = 'dot';
      topText.textContent = 'Esperando agentes';
      hubDot.className = 'dot';
      hubText.textContent = 'Sin agentes';
      incTitle.textContent = 'Esperando conexión';
    }

    const agentsWrap = document.getElementById('agents-list');
    const agents = data.agents || [];

    // Sync Quick Print agent selector
    const qpSel = document.getElementById('qp-agent');
    const qpBtn = document.getElementById('qp-btn');
    if (qpSel) {
      const prevVal = qpSel.value;
      if (!agents.length) {
        qpSel.innerHTML = '<option value="">Sin agentes</option>';
        if (qpBtn) qpBtn.disabled = true;
      } else {
        qpSel.innerHTML = agents.map((ag) => `<option value="${escapeAttr(ag.agent_id)}">${escapeHtml(ag.agent_id)}</option>`).join('');
        if (prevVal && agents.some((a) => a.agent_id === prevVal)) {
          qpSel.value = prevVal;
        }
        if (qpBtn && qpBtn.textContent !== 'Enviando...') qpBtn.disabled = false;
      }
    }
    const sampleAgent = agents[0]?.agent_id || 'TU_AGENT_ID';
    const sampleLan = agents[0]?.lan_url || 'http://192.168.1.100:7777';
    const samplePrinter = agents[0]?.printers?.[0]?.alias || 'impresora_1';
    const apiExampleEl = document.getElementById('server-api-example');
    if (apiExampleEl) {
      serverSnippets = {
        js: `// ID único automático por tablet/PC (se guarda 1 vez en el equipo)
const devId = localStorage.adeprint_dev ||= 'dev_' + crypto.randomUUID().slice(0, 12);

// 1 sola llamada para imprimir (PDF, imagen, URL o texto)
await fetch('${endpointUrl}', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    agent_id: '${sampleAgent}',
    device_id: devId,
    printer_alias: '${samplePrinter}', // opcional si solo hay 1 impresora
    url: 'https://tu-sistema.com/documento.pdf'
  })
});
// Opcional para listar impresoras en Ajustes del POS:
// GET ${location.origin}/printers?agent_id=${sampleAgent}`,
        php: `$ch = curl_init('${endpointUrl}');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
  CURLOPT_POSTFIELDS => json_encode([
    'agent_id' => '${sampleAgent}',
    'device_id' => $deviceId, // único por equipo
    'printer_alias' => '${samplePrinter}',
    'url' => 'https://tu-sistema.com/documento.pdf'
  ])
]);
$res = curl_exec($ch);`,
        python: `import requests

requests.post('${endpointUrl}', json={
    'agent_id': '${sampleAgent}',
    'device_id': 'equipo-01',  # único por equipo
    'printer_alias': '${samplePrinter}',
    'url': 'https://tu-sistema.com/documento.pdf'
})`,
        curl: `curl -X POST ${endpointUrl} \\
  -H "Content-Type: application/json" \\
  -d '{"agent_id":"${sampleAgent}","device_id":"equipo-01","printer_alias":"${samplePrinter}","url":"https://tu-sistema.com/documento.pdf"}'`
      };
      apiExampleEl.textContent = serverSnippets[serverDocLang];
    }
    if (!agents.length) {
      agentsWrap.innerHTML = '<div class="empty-inline">Ningún agente conectado</div>';
    } else {
      agentsWrap.innerHTML = agents.map((ag) => {
        const printersHTML = (ag.printers || []).length
          ? ag.printers.map((p) => `<span class="printer-chip"><span class="dot ${dotClass(p.status)}"></span>${escapeHtml(p.alias)}</span>`).join('')
          : '<span class="muted-sm">Sin impresoras reportadas</span>';
        const ownerTag = ag.user_name ? `<span class="muted-sm">· ${escapeHtml(ag.user_name)}</span>` : '';
        return `
          <div class="agent-card">
            <div class="agent-top">
              <button type="button" class="agent-id-btn" title="Copiar agent_id" onclick="copyAgentId('${escapeAttr(ag.agent_id)}')">
                <span class="dot ok"></span>
                <span>${escapeHtml(ag.agent_id)}</span>
                ${ownerTag}
              </button>
              <button type="button" class="btn dark sm" onclick="testAgentPrint('${escapeAttr(ag.agent_id)}')">Probar</button>
            </div>
            <div class="agent-printers">${printersHTML}</div>
          </div>
        `;
      }).join('');
    }

    // Render Users & Tokens table
    const users = data.users || [];
    const usersBody = document.getElementById('users-body');
    if (!users.length) {
      usersBody.innerHTML = '<tr><td colspan="5" class="empty">Sin usuarios creados todavía</td></tr>';
    } else {
      usersBody.innerHTML = users.map((u) => {
        const expText = u.expires_at ? ` · vence ${new Date(u.expires_at * 1000).toLocaleDateString()}` : '';
        return `
          <tr>
            <td>
              <strong>${escapeHtml(u.name)}</strong><br />
              <span class="muted-sm mono">${escapeHtml(u.email)}</span>
            </td>
            <td class="mono muted-sm">${u.max_devices} eq · ${u.max_printers} imp${escapeHtml(expText)}</td>
            <td>
              <span class="status-inline">
                <span class="dot ${u.active ? 'ok' : 'err'}"></span>
                ${u.active ? 'Activo' : 'Suspendido'}
              </span>
            </td>
            <td>
              <div class="token-cell">
                <code class="token-preview" title="${escapeAttr(u.token)}">${escapeHtml(u.token)}</code>
                <button type="button" class="btn light sm" onclick="copyUserToken('${escapeAttr(u.token)}')">Copiar</button>
              </div>
            </td>
            <td class="right">
              <div class="row-actions">
                <button type="button" class="btn light sm" onclick="regenUserToken('${escapeAttr(u.id)}')" title="Regenerar token">Nuevo token</button>
                <button type="button" class="btn light sm" onclick="toggleUser('${escapeAttr(u.id)}', ${!u.active})">${u.active ? 'Suspender' : 'Activar'}</button>
                <button type="button" class="btn light sm danger" onclick="deleteUser('${escapeAttr(u.id)}')">Eliminar</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }

    const jobs = data.recent_jobs || [];
    document.getElementById('jobs-count').textContent = `${jobs.length} trabajos`;
    const tbody = document.getElementById('jobs-body');
    if (!jobs.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty">Sin impresiones recientes</td></tr>';
    } else {
      tbody.innerHTML = jobs.map((j) => {
        const isLan = j.channel === 'lan' || j.channel === 'local';
        const machineInfo = j.client_ip && j.client_ip !== j.source
          ? `${j.source} · ${j.client_ip}`
          : (j.client_ip || j.source || '—');
        return `
          <tr>
            <td class="mono">${escapeHtml(j.job_id)}</td>
            <td class="mono muted-sm">${escapeHtml(j.agent_id || '—')}</td>
            <td><strong>${escapeHtml(j.printer_alias)}</strong></td>
            <td class="mono muted-sm">${escapeHtml(machineInfo)}</td>
            <td><span class="via-pill ${isLan ? 'lan' : ''}">${isLan ? 'LAN' : 'NUBE'}</span></td>
            <td><span class="status-inline"><span class="dot ${dotClass(j.status)}"></span>${statusLabel(j.status)}</span></td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    console.error(err);
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

initAuth();

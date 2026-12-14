const endpointUrl = `${location.origin}/print`;
document.getElementById('endpoint-url').textContent = endpointUrl;

let authMode = 'login'; // 'setup' | 'login'
let pollTimer = null;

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
    document.getElementById('auth-title').textContent = 'Configurar cuenta de dueño';
    document.getElementById('auth-sub').textContent = 'Primera vez: ingresá tu correo y contraseña de Superadmin. Se guardan cifrados en el servidor.';
    document.getElementById('auth-submit').textContent = 'Crear dueño y entrar';
    confirmWrap.classList.remove('hidden');
    document.getElementById('auth-confirm').required = true;
  } else {
    document.getElementById('auth-title').textContent = 'Iniciar sesión';
    document.getElementById('auth-sub').textContent = 'Ingresá con tu cuenta de dueño de AdePrint.';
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
    showToast(authMode === 'setup' ? 'Cuenta de dueño creada y cifrada' : 'Sesión iniciada');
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

    document.getElementById('top-ram').textContent = `${data.rss_mb} MB`;
    if (data.owner_email) document.getElementById('owner-email-pill').textContent = data.owner_email;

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
    if (!agents.length) {
      agentsWrap.innerHTML = '<div class="empty-inline">Ningún agente conectado</div>';
    } else {
      agentsWrap.innerHTML = agents.map((ag) => {
        const printersHTML = (ag.printers || []).length
          ? ag.printers.map((p) => `<span class="printer-chip"><span class="dot ${dotClass(p.status)}"></span>${escapeHtml(p.alias)}</span>`).join('')
          : '<span class="muted-sm">Sin impresoras reportadas</span>';
        return `
          <div class="agent-card">
            <div class="agent-top">
              <button type="button" class="agent-id-btn" title="Copiar agent_id" onclick="copyAgentId('${escapeAttr(ag.agent_id)}')">
                <span class="dot ok"></span>
                <span>${escapeHtml(ag.agent_id)}</span>
              </button>
              <button type="button" class="btn dark sm" onclick="testAgentPrint('${escapeAttr(ag.agent_id)}')">Probar</button>
            </div>
            <div class="agent-printers">${printersHTML}</div>
          </div>
        `;
      }).join('');
    }

    const jobs = data.recent_jobs || [];
    document.getElementById('jobs-count').textContent = `${jobs.length} trabajos`;
    const tbody = document.getElementById('jobs-body');
    if (!jobs.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty">Sin impresiones recientes</td></tr>';
    } else {
      tbody.innerHTML = jobs.map((j) => `
        <tr>
          <td class="mono">${escapeHtml(j.job_id)}</td>
          <td class="mono muted-sm">${escapeHtml(j.agent_id || '—')}</td>
          <td><strong>${escapeHtml(j.printer_alias)}</strong></td>
          <td class="mono muted-sm">${escapeHtml(j.source)}</td>
          <td><span class="status-inline"><span class="dot ${dotClass(j.status)}"></span>${statusLabel(j.status)}</span></td>
        </tr>
      `).join('');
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

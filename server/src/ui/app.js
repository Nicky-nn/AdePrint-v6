const endpointUrl = `${location.origin}/print`;
document.getElementById('endpoint-url').textContent = endpointUrl;

function showToast(text, isErr = false) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.className = isErr ? 'toast err' : 'toast';
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.className = 'toast hidden'; }, 3600);
}

document.getElementById('copy-endpoint-btn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(endpointUrl);
    showToast(`Copiado: ${endpointUrl}`);
  } catch {
    showToast(endpointUrl);
  }
});

document.getElementById('test-print-btn').addEventListener('click', async () => {
  const btn = document.getElementById('test-print-btn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/test-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error');
    showToast(`Prueba enviada al agente (${data.status})`);
    loadLive();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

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
    const data = await res.json();

    document.getElementById('top-ram').textContent = `${data.rss_mb} MB`;

    const topPill = document.getElementById('top-agent-pill');
    const topDot = document.getElementById('top-agent-dot');
    const topText = document.getElementById('top-agent-text');
    const hubDot = document.getElementById('hub-dot');
    const hubText = document.getElementById('hub-state-text');
    const incTitle = document.getElementById('incoming-title');

    if (data.sending_count > 0 || data.queued_count > 0) {
      topPill.className = 'pill warn';
      topDot.className = 'dot warn';
      topText.textContent = data.queued_count > 0 ? `En cola (${data.queued_count})` : 'Enviando al agente...';
      hubDot.className = 'dot warn';
      hubText.textContent = 'Mandando al agente';
      incTitle.textContent = `Conectado · ${data.sending_count} enviando${data.queued_count > 0 ? ' · ' + data.queued_count + ' en cola' : ''}`;
    } else if (data.agent_online) {
      topPill.className = 'pill ok';
      topDot.className = 'dot ok';
      topText.textContent = 'Agente conectado';
      hubDot.className = 'dot ok';
      hubText.textContent = 'Conectado';
      incTitle.textContent = 'Listo para imprimir';
    } else {
      topPill.className = 'pill';
      topDot.className = 'dot';
      topText.textContent = 'Esperando agente';
      hubDot.className = 'dot';
      hubText.textContent = 'Sin agente';
      incTitle.textContent = 'Esperando conexión';
    }

    document.getElementById('hub-lan').textContent = data.lan_ip ? `${data.lan_ip}:7777` : 'Sin agente en línea';
    document.getElementById('test-print-btn').disabled = !data.agent_online;

    const pWrap = document.getElementById('printers-list');
    const printers = data.printers || [];
    if (!data.agent_online && !printers.length) {
      pWrap.innerHTML = '<div class="empty-inline">Ningún agente conectado</div>';
    } else if (!printers.length) {
      pWrap.innerHTML = '<div class="empty-inline">Agente conectado (sin impresoras aún)</div>';
    } else {
      pWrap.innerHTML = printers.map((p) => `
        <div class="printer-row">
          <span class="printer-name">${escapeHtml(p.alias)}</span>
          <span class="printer-status">
            <span class="dot ${dotClass(p.status)}"></span>
            ${statusLabel(p.status)}
          </span>
        </div>
      `).join('');
    }

    const jobs = data.recent_jobs || [];
    document.getElementById('jobs-count').textContent = `${jobs.length} trabajos`;
    const tbody = document.getElementById('jobs-body');
    if (!jobs.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">Sin impresiones recientes</td></tr>';
    } else {
      tbody.innerHTML = jobs.map((j) => `
        <tr>
          <td class="mono">${escapeHtml(j.job_id)}</td>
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

loadLive();
setInterval(loadLive, 2500);

// Crisp Lucide vector icon set (100% offline, MIT licensed paths)
const ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    printer:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/></svg>',
    "file-text":
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
    settings:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    server: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>',
    laptop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>',
    tablet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><line x1="12" x2="12.01" y1="18" y2="18"/></svg>',
    smartphone:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    radar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34"/><path d="M4 6h.01"/><path d="M2.29 9.62A10 10 0 1 0 21.31 8.35"/><path d="M16.24 7.76A6 6 0 1 0 8.23 16.67"/><path d="M12 18h.01"/><path d="M17.99 11.66A6 6 0 0 1 15.77 16.67"/><circle cx="12" cy="12" r="2"/><path d="m13.41 10.59 5.66-5.66"/></svg>',
    refresh:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    activity:
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
};

function icon(name) {
    return ICONS[name] || "";
}

// Hydrate static [data-icon] placeholders
document.querySelectorAll("[data-icon]").forEach((el) => {
    el.innerHTML = icon(el.dataset.icon);
});

let state = {
    stations: [],
    printers: [],
    detected: [],
    jobs: [],
    lanUrl: "http://127.0.0.1:7777",
    cloudConnected: false,
    hasToken: false,
    scanning: false,
};

let selectedStationType = "pc";
let activatingIdx = null;
let aliasDraft = "";
let ctxPrinterAlias = null;
let editingPrinterOldAlias = null;
let selectedPaperWidth = 80;

async function api(path, opts = {}) {
    const res = await fetch(path, {
        headers: { "Content-Type": "application/json" },
        ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

function showToast(text, isErr = false) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.className = isErr ? "toast err" : "toast";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => {
        el.className = "toast hidden";
    }, 3800);
}

// Navigation
function switchView(name) {
    document
        .querySelectorAll(".view")
        .forEach((v) => v.classList.remove("active"));
    document
        .querySelectorAll(".nav-item")
        .forEach((b) => b.classList.remove("active"));
    document.getElementById(`view-${name}`)?.classList.add("active");
    document
        .querySelector(`.nav-item[data-view="${name}"]`)
        ?.classList.add("active");
    if (name === "home") requestAnimationFrame(drawWires);
}
document
    .querySelectorAll(".nav-item")
    .forEach((b) =>
        b.addEventListener("click", () => switchView(b.dataset.view)),
    );
document
    .querySelectorAll("[data-jump]")
    .forEach((b) =>
        b.addEventListener("click", () => switchView(b.dataset.jump)),
    );

// Modals
function openModal(id) {
    document.getElementById(id)?.classList.remove("hidden");
}
function closeModal(id) {
    document.getElementById(id)?.classList.add("hidden");
    if (id === "printer-modal") {
        activatingIdx = null;
        aliasDraft = "";
    }
}
document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
});
document.querySelectorAll(".modal-backdrop").forEach((bg) => {
    bg.addEventListener("click", (e) => {
        if (e.target === bg) closeModal(bg.id);
    });
});

// Station Modal
function openStationModal() {
    document.getElementById("station-name").value = "";
    openModal("station-modal");
    setTimeout(() => document.getElementById("station-name").focus(), 40);
}
document
    .getElementById("open-station-modal-btn")
    .addEventListener("click", openStationModal);
document
    .getElementById("inline-add-station-btn")
    .addEventListener("click", openStationModal);

document.querySelectorAll(".type-option").forEach((opt) => {
    opt.addEventListener("click", () => {
        document
            .querySelectorAll(".type-option")
            .forEach((o) => o.classList.remove("active"));
        opt.classList.add("active");
        selectedStationType = opt.dataset.type;
    });
});

document
    .getElementById("station-form")
    .addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = document.getElementById("station-name").value.trim();
        if (!name) return;
        try {
            const created = await api("/api/local/stations", {
                method: "POST",
                body: JSON.stringify({
                    name,
                    device_type: selectedStationType,
                }),
            });
            closeModal("station-modal");
            showToast(`Equipo "${name}" agregado`);
            await loadStatus();
            if (created && created.id) {
                openConnectStationModal(created.id);
            }
        } catch (err) {
            showToast(err.message, true);
        }
    });

// Printer Discovery Modal
async function openPrinterModal() {
    openModal("printer-modal");
    renderDetectedModal();
    if (!state.detected.length && !state.scanning) {
        await runScan();
    }
}
document
    .getElementById("open-printer-modal-btn")
    .addEventListener("click", openPrinterModal);
document
    .getElementById("inline-add-printer-btn")
    .addEventListener("click", openPrinterModal);
document.getElementById("modal-scan-btn").addEventListener("click", runScan);

async function runScan() {
    state.scanning = true;
    activatingIdx = null;
    renderDetectedModal();
    try {
        const res = await api("/api/local/scan", { method: "POST" });
        state.detected = res.detected_printers || [];
        showToast(
            state.detected.length
                ? `${state.detected.length} impresora(s) detectada(s)`
                : "Sin impresoras nuevas",
        );
    } catch (err) {
        showToast(err.message, true);
    } finally {
        state.scanning = false;
        await loadStatus();
        renderDetectedModal();
    }
}

function dotClass(status) {
    if (status === "online" || status === "printed") return "ok";
    if (
        status === "detected" ||
        status === "unknown" ||
        status === "queued" ||
        status === "printing"
    )
        return "warn";
    return "err";
}

function statusText(status) {
    const m = {
        online: "En línea",
        detected: "Detectada",
        no_paper: "Sin papel",
        cover_open: "Tapa abierta",
        offline: "Offline",
        error: "Error",
        unknown: "Lista",
        printed: "Impreso",
        already_printed: "Duplicado",
        expired: "Expirado",
        failed: "Error",
        queued: "En cola",
        printing: "Imprimiendo",
    };
    return m[status] || status || "—";
}

function stationIconName(type) {
    if (type === "tablet") return "tablet";
    if (type === "mobile") return "smartphone";
    return "laptop";
}

function stationTypeLabel(type) {
    if (type === "tablet") return "Tablet · LAN / Nube";
    if (type === "mobile") return "Celular · Nube";
    return "PC · Red LAN";
}

function transportLabel(p) {
    if (p.driver_type === "escpos_usb" || p.transport === "usb_raw")
        return "USB sin driver";
    if (p.driver_type === "escpos_tcp" || p.transport === "network")
        return "Red :9100";
    return "Cola SO";
}

function sourceText(src) {
    const m = {
        local: "Local",
        lan: "Red LAN",
        cloud: "Nube",
        gui_test: "Prueba",
    };
    return m[src] || src || "Local";
}

// Render Topology Columns
function renderTopology() {
    document.getElementById("stations-count").textContent = String(
        state.stations.length,
    );
    document.getElementById("printers-count").textContent = String(
        state.printers.length,
    );

    const nowSec = Math.floor(Date.now() / 1000);
    const stList = document.getElementById("stations-list");
    stList.innerHTML = state.stations
        .map((st) => {
            const isBound = Boolean(st.bound_device_id);
            const isOnline =
                isBound && st.last_seen && nowSec - st.last_seen < 120;
            const model = st.device_model || stationTypeLabel(st.device_type);
            let statusLine = `Libre · ${stationTypeLabel(st.device_type)}`;
            let dotCls = "";
            if (isOnline) {
                statusLine = `Vinculado · ${model}${st.last_ip ? " · " + st.last_ip : ""}`;
                dotCls = "ok";
            } else if (isBound) {
                statusLine = `Vinculado (${model}) · Inactivo`;
                dotCls = "warn";
            }
            return `
      <div class="node-item station-node" data-node-side="left" data-online="${isOnline ? "1" : "0"}">
        <div class="node-ico">${icon(stationIconName(st.device_type))}</div>
        <div class="node-info">
          <div class="node-title">${escapeHtml(st.name)}</div>
          <div class="node-meta">
            <span class="dot ${dotCls}"></span>
            <span>${escapeHtml(statusLine)}</span>
          </div>
        </div>
        <div class="node-actions">
          <button type="button" class="ico-btn" title="Enlace de vinculación" onclick="openConnectStationModal('${escapeAttr(st.id)}')">${icon("link")}</button>
          <button type="button" class="ico-btn del" title="Eliminar y liberar cupo" onclick="deleteStation('${escapeAttr(st.id)}')">${icon("trash")}</button>
        </div>
      </div>
    `;
        })
        .join("");

    const prList = document.getElementById("printers-list");
    prList.innerHTML = state.printers
        .map((p) => {
            const pw =
                p.paper_width >= 32 && p.paper_width <= 150
                    ? p.paper_width
                    : 80;
            return `
      <div class="node-item printer-node" data-node-side="right" title="Clic derecho para configurar" oncontextmenu="openPrinterContextMenu(event, '${escapeAttr(p.alias)}')">
        <div class="node-ico">${icon("printer")}</div>
        <div class="node-info">
          <div class="node-title">${escapeHtml(p.alias)} <span class="size-badge">${pw}mm</span></div>
          <div class="node-meta">
            <span class="dot ${dotClass(p.last_status)}"></span>
            <span>${statusText(p.last_status)} · ${transportLabel(p)}</span>
          </div>
        </div>
        <div class="node-actions">
          <button type="button" class="ico-btn" title="Configurar (clic derecho)" onclick="openEditPrinterModal('${escapeAttr(p.alias)}')">${icon("settings")}</button>
          <button type="button" class="ico-btn" title="Imprimir prueba" onclick="testActivePrinter('${escapeAttr(p.alias)}')">${icon("play")}</button>
        </div>
      </div>
    `;
        })
        .join("");

    requestAnimationFrame(drawWires);
}

// Dynamically draw crisp cubic bezier wires from every Equipo -> PC Padre -> every Impresora
function drawWires() {
    const grid = document.getElementById("topology-grid");
    const svg = document.getElementById("topology-svg");
    const hub = document.getElementById("hub-node");
    if (!grid || !svg || !hub) return;

    const gridRect = grid.getBoundingClientRect();
    if (gridRect.width < 600) {
        svg.innerHTML = "";
        return;
    }

    svg.setAttribute("viewBox", `0 0 ${gridRect.width} ${gridRect.height}`);
    const hubRect = hub.getBoundingClientRect();
    const hubLeftX = hubRect.left - gridRect.left;
    const hubRightX = hubRect.right - gridRect.left;
    const hubMidY = hubRect.top - gridRect.top + hubRect.height / 2;

    const paths = [];

    grid.querySelectorAll('[data-node-side="left"]').forEach((node) => {
        const r = node.getBoundingClientRect();
        const x1 = r.right - gridRect.left;
        const y1 = r.top - gridRect.top + r.height / 2;
        const x2 = hubLeftX;
        const y2 = hubMidY;
        const dx = (x2 - x1) * 0.5;
        const activeCls = node.dataset.online === "1" ? "active" : "";
        paths.push(
            `<path class="wire-path ${activeCls}" d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" />`,
        );
    });

    grid.querySelectorAll('[data-node-side="right"]').forEach((node) => {
        const r = node.getBoundingClientRect();
        const x1 = hubRightX;
        const y1 = hubMidY;
        const x2 = r.left - gridRect.left;
        const y2 = r.top - gridRect.top + r.height / 2;
        const dx = (x2 - x1) * 0.5;
        paths.push(
            `<path class="wire-path active" d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" />`,
        );
    });

    svg.innerHTML = paths.join("");
}

window.addEventListener("resize", drawWires);

function renderDetectedModal() {
    const btn = document.getElementById("modal-scan-btn");
    const ico = document.getElementById("modal-scan-ico");
    const lbl = document.getElementById("modal-scan-label");
    const dot = document.getElementById("modal-scan-dot");
    const txt = document.getElementById("modal-scan-text");

    btn.disabled = state.scanning;
    ico.classList.toggle("spin", state.scanning);
    lbl.textContent = state.scanning ? "Escaneando..." : "Escanear ahora";
    dot.className = state.scanning ? "dot warn" : "dot ok";
    txt.textContent = state.scanning
        ? "Buscando USB sin driver y puerto :9100 en la red..."
        : `${state.detected.length} impresora(s) detectada(s)`;

    const list = document.getElementById("modal-detected-list");
    if (!state.detected.length) {
        list.innerHTML =
            '<div class="empty-block">No se encontraron impresoras aún. Conectá una térmica por USB o red (:9100) y tocá <strong>Escanear ahora</strong>.</div>';
        return;
    }

    const activeTargets = new Set(
        state.printers.map((p) => `${p.driver_type}|${p.target}`),
    );
    list.innerHTML = state.detected
        .map((d, idx) => {
            const isActive = activeTargets.has(`${d.driver_type}|${d.target}`);
            const isEditing = activatingIdx === idx;

            let rightHTML = "";
            if (isEditing) {
                rightHTML = `
        <form class="inline-alias-form" onsubmit="confirmActivatePrinter(event, ${idx})">
          <input type="text" id="modal-alias-input" value="${escapeAttr(aliasDraft)}" placeholder="alias" oninput="aliasDraft = this.value" required />
          <button type="submit" class="btn dark sm">OK</button>
          <button type="button" class="btn light sm" onclick="cancelActivatePrinter()">&times;</button>
        </form>
      `;
            } else {
                rightHTML = `
        <button type="button" class="btn light sm" onclick="testDetected(${idx})">Probar</button>
        ${
            isActive
                ? '<span class="mini-pill ok">Conectada</span>'
                : `<button type="button" class="btn dark sm" onclick="startActivatePrinter(${idx})">Conectar</button>`
        }
      `;
            }

            return `
      <div class="det-row">
        <div class="det-left">
          <div class="node-ico">${icon("printer")}</div>
          <div class="node-info">
            <div class="node-title">${escapeHtml(d.name)}</div>
            <div class="node-meta mono">
              <span class="dot ${dotClass(d.status)}"></span>
              <span>${transportLabel(d)} · ${escapeHtml(d.target)}</span>
            </div>
          </div>
        </div>
        <div class="det-right">${rightHTML}</div>
      </div>
    `;
        })
        .join("");

    if (activatingIdx !== null) {
        const inp = document.getElementById("modal-alias-input");
        if (inp) {
            inp.focus();
            inp.select();
        }
    }
}

window.startActivatePrinter = (idx) => {
    const d = state.detected[idx];
    if (!d) return;
    activatingIdx = idx;
    aliasDraft = d.suggested_alias || "impresora";
    renderDetectedModal();
};

window.cancelActivatePrinter = () => {
    activatingIdx = null;
    aliasDraft = "";
    renderDetectedModal();
};

window.confirmActivatePrinter = async (e, idx) => {
    e.preventDefault();
    const d = state.detected[idx];
    const alias = (aliasDraft || "").trim();
    if (!d || !alias) return;
    try {
        await api("/api/local/printers", {
            method: "POST",
            body: JSON.stringify({
                alias,
                driver_type: d.driver_type,
                target: d.target,
                enabled: true,
            }),
        });
        activatingIdx = null;
        aliasDraft = "";
        showToast(`Impresora "${alias}" conectada`);
        await loadStatus();
        renderDetectedModal();
    } catch (err) {
        showToast(err.message, true);
    }
};

window.testDetected = async (idx) => {
    const d = state.detected[idx];
    if (!d) return;
    try {
        await api("/api/local/printers/test-direct", {
            method: "POST",
            body: JSON.stringify({
                driver_type: d.driver_type,
                target: d.target,
                label: d.name,
            }),
        });
        showToast(`Prueba enviada a ${d.name}`);
    } catch (err) {
        showToast(err.message, true);
    }
};

window.testActivePrinter = async (alias) => {
    try {
        await api(`/api/local/printers/${encodeURIComponent(alias)}/test`, {
            method: "POST",
        });
        showToast(`Ticket de prueba enviado a ${alias}`);
        loadStatus();
    } catch (err) {
        showToast(err.message, true);
    }
};

window.deletePrinter = async (alias) => {
    try {
        await api(`/api/local/printers/${encodeURIComponent(alias)}`, {
            method: "DELETE",
        });
        showToast(`Impresora "${alias}" desconectada`);
        loadStatus();
    } catch (err) {
        showToast(err.message, true);
    }
};

window.deleteStation = async (id) => {
    try {
        await api(`/api/local/stations/${encodeURIComponent(id)}`, {
            method: "DELETE",
        });
        showToast("Equipo quitado");
        loadStatus();
    } catch (err) {
        showToast(err.message, true);
    }
};

// Connect Station Modal (direct LAN test URL + fetch snippet)
let currentClientUrl = "";
let currentCloudClientUrl = "";
let currentSnippet = "";

window.openConnectStationModal = (id) => {
    const st = state.stations.find((s) => s.id === id);
    if (!st) return;
    const base = state.lanUrl || "http://127.0.0.1:7777";
    const defaultAlias =
        state.printers[0] && state.printers[0].alias
            ? state.printers[0].alias
            : "impresora_1";
    currentClientUrl = `${base}/client?station=${encodeURIComponent(st.id)}&name=${encodeURIComponent(st.name)}`;

    const cloudWrap = document.getElementById("connect-cloud-wrap");
    if (state.relayUrl) {
        const cleanRelay = state.relayUrl.replace(/\/$/, "");
        currentCloudClientUrl = `${cleanRelay}/client?agent=${encodeURIComponent(state.agentId || "")}&station=${encodeURIComponent(st.id)}&name=${encodeURIComponent(st.name)}`;
        document.getElementById("connect-cloud-url").textContent = currentCloudClientUrl;
        cloudWrap.classList.remove("hidden");
    } else {
        currentCloudClientUrl = "";
        cloudWrap.classList.add("hidden");
    }
    currentSnippet = `fetch('${base}/print', {
  method: 'POST',
  targetAddressSpace: 'local', // Chrome 138+ / Edge: permite HTTPS -> LAN HTTP
  headers: {
    'Content-Type': 'application/json',
    'X-Station-ID': '${st.id}',
    'X-Device-ID': localStorage.getItem('adeprint_device_id')
  },
  body: JSON.stringify({
    job_id: 'job-' + Date.now(),
    printer_alias: '${defaultAlias}',
    format: 'escpos_text',
    payload: 'Hola desde ${st.name}\\n',
    cut: true
  })
});`;

    document.getElementById("connect-station-title").textContent =
        `Vincular "${st.name}"`;
    document.getElementById("connect-station-sub").textContent =
        st.bound_device_id
            ? `Este enlace ya está casado con ${st.device_model || "un dispositivo"}. Otro equipo será rechazado.`
            : "El primer equipo que abra este enlace quedará casado exclusivamente con este cupo.";
    document.getElementById("connect-client-url").textContent =
        currentClientUrl;
    document.getElementById("connect-code-snippet").textContent =
        currentSnippet;
    openModal("connect-station-modal");
};

document
    .getElementById("copy-client-url-btn")
    .addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(currentClientUrl);
            showToast("Enlace LAN copiado");
        } catch {
            showToast(currentClientUrl);
        }
    });

document
    .getElementById("copy-cloud-url-btn")
    .addEventListener("click", async () => {
        if (!currentCloudClientUrl) return;
        try {
            await navigator.clipboard.writeText(currentCloudClientUrl);
            showToast("Enlace 4G / Nube copiado");
        } catch {
            showToast(currentCloudClientUrl);
        }
    });

document
    .getElementById("copy-snippet-btn")
    .addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(currentSnippet);
            showToast("Código copiado");
        } catch {
            showToast("No se pudo copiar");
        }
    });

document.getElementById("copy-doc-smart").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText(document.getElementById("doc-code-smart").textContent);
        showToast("Código copiado");
    } catch {}
});

let agentDocLang = "js";
let agentSnippets = {};

document.querySelectorAll("#agent-lang-tabs .lang-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
        agentDocLang = btn.dataset.lang;
        document.querySelectorAll("#agent-lang-tabs .lang-tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        if (agentSnippets[agentDocLang]) {
            document.getElementById("doc-code-smart").textContent = agentSnippets[agentDocLang];
        }
    });
});

// Right-Click Context Menu for Printers
const ctxMenu = document.getElementById("printer-context-menu");

function closeContextMenu() {
    ctxMenu.classList.add("hidden");
    ctxPrinterAlias = null;
}

window.openPrinterContextMenu = (e, alias) => {
    e.preventDefault();
    ctxPrinterAlias = alias;
    ctxMenu.classList.remove("hidden");

    const menuW = ctxMenu.offsetWidth || 220;
    const menuH = ctxMenu.offsetHeight || 130;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 10);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 10);
    ctxMenu.style.left = `${Math.max(8, x)}px`;
    ctxMenu.style.top = `${Math.max(8, y)}px`;
};

document.addEventListener("click", (e) => {
    if (!ctxMenu.classList.contains("hidden") && !ctxMenu.contains(e.target)) {
        closeContextMenu();
    }
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
        closeContextMenu();
        closeModal("edit-printer-modal");
        closeModal("station-modal");
        closeModal("printer-modal");
    }
});

document.getElementById("ctx-edit").addEventListener("click", () => {
    const alias = ctxPrinterAlias;
    closeContextMenu();
    if (alias) openEditPrinterModal(alias);
});
document.getElementById("ctx-test").addEventListener("click", () => {
    const alias = ctxPrinterAlias;
    closeContextMenu();
    if (alias) testActivePrinter(alias);
});
document.getElementById("ctx-delete").addEventListener("click", () => {
    const alias = ctxPrinterAlias;
    closeContextMenu();
    if (alias) deletePrinter(alias);
});

// Edit Printer Settings Modal (editable mm width, auto-cut, rename)
const widthInput = document.getElementById("edit-printer-width");

function syncWidthChips(val) {
    const num = Number(val);
    document.querySelectorAll(".mm-chip").forEach((btn) => {
        btn.classList.toggle("active", Number(btn.dataset.width) === num);
    });
}

document.querySelectorAll(".mm-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
        widthInput.value = btn.dataset.width;
        syncWidthChips(btn.dataset.width);
    });
});

widthInput.addEventListener("input", () => syncWidthChips(widthInput.value));

window.openEditPrinterModal = (alias) => {
    const p = state.printers.find((x) => x.alias === alias);
    if (!p) return;
    editingPrinterOldAlias = p.alias;
    document.getElementById("edit-printer-alias").value = p.alias;
    document.getElementById("edit-printer-target").textContent =
        `${transportLabel(p)} · ${p.target}`;
    const pw = p.paper_width >= 32 && p.paper_width <= 150 ? p.paper_width : 80;
    widthInput.value = pw;
    syncWidthChips(pw);
    document.getElementById("edit-printer-autocut").checked =
        p.auto_cut !== false;
    openModal("edit-printer-modal");
    setTimeout(() => document.getElementById("edit-printer-alias").focus(), 40);
};

document
    .getElementById("edit-printer-form")
    .addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!editingPrinterOldAlias) return;
        const newAlias = document
            .getElementById("edit-printer-alias")
            .value.trim();
        const paperWidth = Number(widthInput.value) || 80;
        const autoCut = document.getElementById("edit-printer-autocut").checked;
        if (!newAlias) return;
        try {
            await api(
                `/api/local/printers/${encodeURIComponent(editingPrinterOldAlias)}`,
                {
                    method: "PUT",
                    body: JSON.stringify({
                        alias: newAlias,
                        paper_width: paperWidth,
                        auto_cut: autoCut,
                    }),
                },
            );
            closeModal("edit-printer-modal");
            showToast(`Impresora actualizada (${paperWidth} mm)`);
            loadStatus();
        } catch (err) {
            showToast(err.message, true);
        }
    });

function renderJobsAndStats() {
    const jobs = state.jobs;
    document.getElementById("nav-jobs-count").textContent = String(jobs.length);
    document.getElementById("stat-stations").textContent = String(
        state.stations.length,
    );
    document.getElementById("stat-printers").textContent = String(
        state.printers.length,
    );
    document.getElementById("stat-printed").textContent = String(
        jobs.filter((j) => j.status === "printed").length,
    );

    const homeBody = document.getElementById("home-jobs-body");
    homeBody.innerHTML = !jobs.length
        ? '<tr><td colspan="4" class="empty">Sin trabajos recientes todavía</td></tr>'
        : jobs
              .slice(0, 5)
              .map(
                  (j) => `
      <tr>
        <td class="mono">${escapeHtml(j.job_id)}</td>
        <td><strong>${escapeHtml(j.printer_alias)}</strong></td>
        <td>${escapeHtml(sourceText(j.source))}</td>
        <td><span class="status-inline"><span class="dot ${dotClass(j.status)}"></span>${statusText(j.status)}</span></td>
      </tr>
    `,
              )
              .join("");

    const fullBody = document.getElementById("full-jobs-body");
    fullBody.innerHTML = !jobs.length
        ? '<tr><td colspan="5" class="empty">Sin trabajos registrados todavía</td></tr>'
        : jobs
              .map(
                  (j) => `
      <tr>
        <td class="mono">${escapeHtml(j.job_id)}</td>
        <td><strong>${escapeHtml(j.printer_alias)}</strong></td>
        <td>${escapeHtml(sourceText(j.source))}</td>
        <td><span class="status-inline"><span class="dot ${dotClass(j.status)}"></span>${statusText(j.status)}</span></td>
        <td class="mono muted-sm">${escapeHtml(j.error_msg || "OK")}</td>
      </tr>
    `,
              )
              .join("");
}

async function copyLanUrl() {
    try {
        await navigator.clipboard.writeText(state.lanUrl);
        showToast(`Dirección LAN copiada: ${state.lanUrl}`);
    } catch {
        showToast(state.lanUrl);
    }
}
document
    .getElementById("sidebar-copy-lan")
    .addEventListener("click", copyLanUrl);
document
    .getElementById("settings-copy-lan")
    .addEventListener("click", copyLanUrl);

document.getElementById("config-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
        await api("/api/local/config", {
            method: "POST",
            body: JSON.stringify({
                relay_url: document.getElementById("relay_url").value.trim(),
                token: document.getElementById("token").value.trim(),
            }),
        });
        document.getElementById("token").value = "";
        showToast("Servidor guardado. Conectando...");
        loadStatus();
    } catch (err) {
        showToast(err.message, true);
    }
});

async function loadStatus() {
    try {
        const s = await api("/api/local/status");
        state.stations = s.stations || [];
        state.printers = s.printers || [];
        state.detected = s.detected_printers || [];
        state.jobs = s.recent_jobs || [];
        state.lanUrl = s.lan_url || "http://127.0.0.1:7777";
        state.relayUrl = s.relay_url || "";
        state.agentId = s.agent_id || "";
        state.cloudConnected = Boolean(s.cloud_connected);
        state.hasToken = Boolean(s.has_token);
        state.scanning = Boolean(s.scanning);

        const shortLan = state.lanUrl.replace(/^https?:\/\//, "");
        document.getElementById("sidebar-lan").textContent = shortLan;
        document.getElementById("hub-lan-ip").textContent = shortLan;
        if (s.agent_id) {
            const idEl = document.getElementById("hub-agent-id");
            if (idEl) idEl.textContent = s.agent_id;
        }
        document.getElementById("settings-lan-url").textContent = state.lanUrl;
        document.getElementById("token-status").textContent = state.hasToken
            ? "Token activo"
            : "Sin token";

        const accBox = document.getElementById("token-account-box");
        const acc = s.account || {};
        if (state.hasToken && (acc.email || acc.name || acc.max_devices)) {
            accBox.classList.remove("hidden");
            document.getElementById("acc-name").textContent = acc.name || "Cuenta vinculada";
            document.getElementById("acc-email").textContent = acc.email || "—";
            document.getElementById("acc-devices").textContent = acc.max_devices
                ? `${state.stations.length} / ${acc.max_devices}`
                : `${state.stations.length} (ilimitado)`;
            document.getElementById("acc-printers").textContent = acc.max_printers
                ? `${state.printers.length} / ${acc.max_printers}`
                : `${state.printers.length} (ilimitado)`;
            document.getElementById("acc-exp").textContent = acc.expires_at
                ? new Date(acc.expires_at * 1000).toLocaleDateString()
                : "Sin vencimiento";
        } else {
            accBox.classList.add("hidden");
        }

        // Populate live API / Integration docs with 1-line SDK (LAN-first always; Cloud only if configured)
        const agentId = s.agent_id || "ag_...";
        const hasCloud = Boolean(s.relay_url);
        const cloudBase = s.relay_url || "";
        const firstPrinter = (state.printers[0] && state.printers[0].alias) ? state.printers[0].alias : "impresora_1";
        document.getElementById("doc-agent-id").textContent = agentId;
        document.getElementById("doc-lan-endpoint").textContent = `${state.lanUrl}/print`;
        document.getElementById("doc-cloud-endpoint").textContent = hasCloud ? `${cloudBase}/print` : "No configurado (Solo LAN)";

        const printEndpoint = hasCloud ? `${cloudBase}/print` : `${state.lanUrl}/print`;

        agentSnippets = {
            js: `${hasCloud ? "// ID único automático por tablet/PC (se guarda 1 vez en el equipo)\nconst devId = localStorage.adeprint_dev ||= 'dev_' + crypto.randomUUID().slice(0, 12);\n\n" : "// En red LAN no hace falta device_id (se identifica por MAC física)\n"}await fetch('${printEndpoint}', {
  method: 'POST',${hasCloud ? "" : "\n  targetAddressSpace: 'local',"}
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({${hasCloud ? `\n    agent_id: '${agentId}',\n    device_id: devId,` : ""}
    printer_alias: '${firstPrinter}', // opcional si solo hay 1 impresora
    url: 'https://tu-sistema.com/documento.pdf'
  })
});
// Opcional para listar impresoras: GET ${hasCloud ? `${cloudBase}/printers?agent_id=${agentId}` : `${state.lanUrl}/printers`}`,
            php: `$ch = curl_init('${printEndpoint}');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
  CURLOPT_POSTFIELDS => json_encode([${hasCloud ? `\n    'agent_id' => '${agentId}',\n    'device_id' => $deviceId,` : ""}
    'printer_alias' => '${firstPrinter}',
    'url' => 'https://tu-sistema.com/documento.pdf'
  ])
]);
$res = curl_exec($ch);`,
            python: `import requests

requests.post('${printEndpoint}', json={${hasCloud ? `\n    'agent_id': '${agentId}',\n    'device_id': 'equipo-01',` : ""}
    'printer_alias': '${firstPrinter}',
    'url': 'https://tu-sistema.com/documento.pdf'
})`,
            curl: `curl -X POST ${printEndpoint} \\
  -H "Content-Type: application/json" \\
  -d '{${hasCloud ? `"agent_id":"${agentId}","device_id":"equipo-01",` : ""}"printer_alias":"${firstPrinter}","url":"https://tu-sistema.com/documento.pdf"}'`,
            pdf_file: `curl -X POST ${state.lanUrl}/print \\
  -F "printer_alias=${firstPrinter}" \\
  -F "file=@documento.pdf"`
        };
        document.getElementById("doc-code-smart").textContent = agentSnippets[agentDocLang];

        const updateCloudPill = (el) => {
            if (state.cloudConnected) {
                el.className = "mini-pill ok";
                el.textContent = "Nube OK";
            } else if (s.relay_url) {
                el.className = "mini-pill warn";
                el.textContent = "Reconectando";
            } else {
                el.className = "mini-pill";
                el.textContent = "Solo LAN";
            }
        };
        updateCloudPill(document.getElementById("hub-cloud-pill"));
        updateCloudPill(document.getElementById("settings-cloud-pill"));

        const relayInput = document.getElementById("relay_url");
        if (document.activeElement !== relayInput && s.relay_url) {
            relayInput.value = s.relay_url;
        }

        const sysDot = document.querySelector(".sys-status .dot");
        const sysTxt = document.querySelector(".sys-status span:last-child");
        if (sysDot) sysDot.className = "dot ok";
        if (sysTxt) sysTxt.textContent = "Sistema activo";

        renderTopology();
        renderJobsAndStats();
        if (
            !document
                .getElementById("printer-modal")
                .classList.contains("hidden") &&
            activatingIdx === null
        ) {
            renderDetectedModal();
        }
    } catch (err) {
        const sysDot = document.querySelector(".sys-status .dot");
        const sysTxt = document.querySelector(".sys-status span:last-child");
        if (sysDot) sysDot.className = "dot warn";
        if (sysTxt) sysTxt.textContent = "Agente local sin conexión";
        console.error(err);
    }
}

function escapeHtml(s) {
    return String(s ?? "").replace(
        /[&<>"']/g,
        (c) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[c],
    );
}

function escapeAttr(s) {
    return escapeHtml(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

loadStatus();
setInterval(loadStatus, 4000);

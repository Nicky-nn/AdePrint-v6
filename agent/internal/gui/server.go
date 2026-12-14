package gui

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/adeprint/adeprint/agent/internal/cloud"
	"github.com/adeprint/adeprint/agent/internal/discovery"
	"github.com/adeprint/adeprint/agent/internal/printer"
	"github.com/adeprint/adeprint/agent/internal/store"
)

type ConnectedClient struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Source   string `json:"source"` // local | lan | cloud
	LastSeen int64  `json:"last_seen"`
}

type Server struct {
	store    *store.Store
	engine   *printer.Engine
	scanner  *discovery.Scanner
	cloud    *cloud.Client
	port     int
	relayURL string

	clientsMu sync.RWMutex
	clients   map[string]ConnectedClient
}

func NewServer(st *store.Store, engine *printer.Engine, scanner *discovery.Scanner, cloudCli *cloud.Client, port int, defaultRelayURL string) *Server {
	if port <= 0 {
		port = 7777
	}
	return &Server{
		store:    st,
		engine:   engine,
		scanner:  scanner,
		cloud:    cloudCli,
		port:     port,
		relayURL: defaultRelayURL,
		clients:  make(map[string]ConnectedClient),
	}
}

func (s *Server) recordClient(r *http.Request, source string) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if host == "" {
		return
	}
	label := host
	if isLoopbackRequest(r) {
		label = "PC Padre"
		source = "local"
	}
	s.clientsMu.Lock()
	s.clients[host] = ConnectedClient{
		ID:       host,
		Label:    label,
		Source:   source,
		LastSeen: time.Now().Unix(),
	}
	s.clientsMu.Unlock()
}

func (s *Server) listClients() []ConnectedClient {
	s.clientsMu.RLock()
	defer s.clientsMu.RUnlock()
	out := make([]ConnectedClient, 0, len(s.clients))
	for _, c := range s.clients {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].LastSeen > out[j].LastSeen
	})
	return out
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	subAssets, _ := fs.Sub(Assets, "assets")
	fileSrv := http.FileServer(http.FS(subAssets))

	// Local config UI & API: strictly loopback-only (127.0.0.1 / ::1),
	// with CORS + Private Network Access headers so the hosted panel (https://app.tudominio.com)
	// can talk directly to 127.0.0.1:7777 from the same machine.
	mux.Handle("GET /", loopbackOnly(fileSrv))
	mux.Handle("GET /assets/", loopbackOnly(http.StripPrefix("/assets/", fileSrv)))
	mux.Handle("OPTIONS /api/local/", withLANHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("GET /api/local/status", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleLocalStatus))))
	mux.Handle("POST /api/local/config", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleSaveConfig))))
	mux.Handle("POST /api/local/scan", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleScanPrinters))))
	mux.Handle("POST /api/local/printers", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleUpsertPrinter))))
	mux.Handle("PUT /api/local/printers/{alias}", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleUpdatePrinter))))
	mux.Handle("DELETE /api/local/printers/{alias}", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleDeletePrinter))))
	mux.Handle("POST /api/local/printers/{alias}/test", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleTestPrint))))
	mux.Handle("POST /api/local/printers/test-direct", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleTestDirect))))
	mux.Handle("POST /api/local/stations", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleAddStation))))
	mux.Handle("DELETE /api/local/stations/{id}", withLANHeaders(loopbackOnly(http.HandlerFunc(s.handleDeleteStation))))

	// LAN-first printing & remote test client endpoints
	mux.Handle("GET /client", withLANHeaders(http.HandlerFunc(s.handleClientPage)))
	mux.Handle("POST /api/lan/ping", withLANHeaders(http.HandlerFunc(s.handleLANPing)))
	mux.Handle("OPTIONS /api/lan/ping", withLANHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("GET /health", withLANHeaders(http.HandlerFunc(s.handleHealth)))
	mux.Handle("GET /printers", withLANHeaders(http.HandlerFunc(s.handleListPublicPrinters)))
	mux.Handle("POST /print", withLANHeaders(http.HandlerFunc(s.handlePrint)))
	mux.Handle("OPTIONS /print", withLANHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("OPTIONS /health", withLANHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("OPTIONS /printers", withLANHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("GET /sdk.js", withLANHeaders(http.HandlerFunc(s.handlePOSSDK)))
	mux.Handle("GET /pos-sdk.js", withLANHeaders(http.HandlerFunc(s.handlePOSSDK)))

	return mux
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	printers, _ := s.store.ListPrinterMappings(r.Context())
	lanIP := discovery.GetLocalLANIP()
	lanURL := ""
	if lanIP != "" {
		lanURL = fmt.Sprintf("http://%s:%d", lanIP, s.port)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":         "ok",
		"lan_ip":         lanIP,
		"lan_url":        lanURL,
		"printers_count": len(printers),
	})
}

func (s *Server) handleListPublicPrinters(w http.ResponseWriter, r *http.Request) {
	printers, err := s.store.ListPrinterMappings(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	type pubPrinter struct {
		Alias      string `json:"alias"`
		DriverType string `json:"driver_type"`
		PaperWidth int    `json:"paper_width"`
		Status     string `json:"status"`
	}
	out := make([]pubPrinter, 0, len(printers))
	for _, p := range printers {
		if !p.Enabled {
			continue
		}
		pw := p.PaperWidth
		if pw == 0 {
			pw = 80
		}
		out = append(out, pubPrinter{
			Alias:      p.Alias,
			DriverType: p.DriverType,
			PaperWidth: pw,
			Status:     p.LastStatus,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"printers": out})
}

func (s *Server) handlePrint(w http.ResponseWriter, r *http.Request) {
	var job printer.PrintJob
	var bodyStationID, bodyDeviceID string
	ct := strings.ToLower(r.Header.Get("Content-Type"))

	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(24 << 20); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid multipart form")
			return
		}
		job.JobID = strings.TrimSpace(r.FormValue("job_id"))
		job.PrinterAlias = strings.TrimSpace(r.FormValue("printer_alias"))
		job.Format = strings.TrimSpace(r.FormValue("format"))
		job.URL = strings.TrimSpace(r.FormValue("url"))
		job.Source = strings.TrimSpace(r.FormValue("source"))
		bodyStationID = strings.TrimSpace(r.FormValue("station_id"))
		bodyDeviceID = strings.TrimSpace(r.FormValue("device_id"))
		if file, _, err := r.FormFile("file"); err == nil {
			defer file.Close()
			raw, rErr := io.ReadAll(io.LimitReader(file, 20<<20))
			if rErr != nil {
				writeErr(w, http.StatusBadRequest, "failed reading uploaded file")
				return
			}
			job.Payload = base64.StdEncoding.EncodeToString(raw)
			if job.Format == "" {
				job.Format = "auto"
			}
		} else {
			job.Payload = r.FormValue("payload")
		}
	} else {
		var req struct {
			printer.PrintJob
			StationID string `json:"station_id"`
			DeviceID  string `json:"device_id"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 25<<20)).Decode(&req); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid json payload")
			return
		}
		job = req.PrintJob
		bodyStationID = strings.TrimSpace(req.StationID)
		bodyDeviceID = strings.TrimSpace(req.DeviceID)
	}

	if job.JobID == "" {
		job.JobID = fmt.Sprintf("job-%d", time.Now().UnixNano())
	}
	// If printer_alias is omitted, fall back to the first enabled printer
	if job.PrinterAlias == "" {
		if list, err := s.store.ListPrinterMappings(r.Context()); err == nil {
			for _, p := range list {
				if p.Enabled {
					job.PrinterAlias = p.Alias
					break
				}
			}
		}
	}
	if job.PrinterAlias == "" {
		writeErr(w, http.StatusBadRequest, "printer_alias is required (no active printers configured)")
		return
	}
	if job.Payload == "" && job.URL == "" {
		writeErr(w, http.StatusBadRequest, "payload or url is required")
		return
	}
	stationID := strings.TrimSpace(r.Header.Get("X-Station-ID"))
	if stationID == "" {
		stationID = bodyStationID
	}
	deviceID := strings.TrimSpace(r.Header.Get("X-Device-ID"))
	if deviceID == "" {
		deviceID = bodyDeviceID
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	mac := discovery.LookupMAC(host)
	if deviceID == "" && mac == "" {
		writeErr(w, http.StatusForbidden, "device_id es obligatorio para identificar el equipo")
		return
	}
	devType, devModel := detectDeviceFromUA(r.UserAgent())
	var st store.Station
	if stationID != "" {
		st, err = s.store.BindOrVerifyStation(r.Context(), stationID, deviceID, devModel, host)
		if errors.Is(err, store.ErrStationNotFound) {
			writeErr(w, http.StatusForbidden, "equipo no registrado en AdePrint")
			return
		}
		if errors.Is(err, store.ErrStationBoundToOther) {
			writeErr(w, http.StatusForbidden, fmt.Sprintf("este enlace ya está vinculado a otro dispositivo (%s)", st.DeviceModel))
			return
		}
	} else {
		maxDev := 0
		if maxStr, ok, _ := s.store.GetState(r.Context(), "max_devices"); ok && maxStr != "" {
			maxDev, _ = strconv.Atoi(maxStr)
		}
		st, err = s.store.AutoRegisterOrVerifyDevice(r.Context(), deviceID, mac, job.Source, devType, devModel, host, maxDev)
		if errors.Is(err, store.ErrDeviceQuotaExceeded) {
			writeErr(w, http.StatusForbidden, fmt.Sprintf("límite alcanzado: tu plan permite hasta %d equipo(s). Eliminá uno en AdePrint para liberar cupo.", maxDev))
			return
		}
		if errors.Is(err, store.ErrDeviceCloned) {
			writeErr(w, http.StatusForbidden, "dispositivo clonado: este device_id ya está casado con otro equipo físico")
			return
		}
	}
	if err != nil {
		writeErr(w, http.StatusForbidden, "dispositivo no autorizado")
		return
	}
	if job.Source == "" {
		job.Source = st.Name
	}
	remoteHost, _, rErr := net.SplitHostPort(r.RemoteAddr)
	if rErr != nil {
		remoteHost = r.RemoteAddr
	}
	if job.ClientIP == "" {
		job.ClientIP = remoteHost
	}
	if job.Source == "" {
		if isLoopbackRequest(r) {
			job.Source = "local"
		} else {
			job.Source = "lan"
		}
	}
	s.recordClient(r, job.Source)

	res := s.engine.Submit(r.Context(), job)
	code := http.StatusOK
	if res.Status == "error" || res.Status == "expired" {
		code = http.StatusUnprocessableEntity
	}
	writeJSON(w, code, res)
}

func (s *Server) handleLocalStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	relayURL, _, _ := s.store.GetState(ctx, "relay_url")
	if relayURL == "" {
		relayURL = s.relayURL
	}
	apiKey, _, _ := s.store.GetState(ctx, "api_key")

	printers, _ := s.store.ListPrinterMappings(ctx)
	jobs, _ := s.store.ListRecentJobs(ctx, 15)
	stations, _ := s.store.ListStations(ctx)
	detected, lastScan, scanning := s.scanner.Snapshot()

	lanIP := discovery.GetLocalLANIP()
	lanURL := ""
	if lanIP != "" {
		lanURL = fmt.Sprintf("http://%s:%d", lanIP, s.port)
	}

	var lastScanUnix int64
	if !lastScan.IsZero() {
		lastScanUnix = lastScan.Unix()
	}

	ownerName, _, _ := s.store.GetState(ctx, "owner_name")
	ownerEmail, _, _ := s.store.GetState(ctx, "owner_email")
	maxDevStr, _, _ := s.store.GetState(ctx, "max_devices")
	maxPrnStr, _, _ := s.store.GetState(ctx, "max_printers")
	expStr, _, _ := s.store.GetState(ctx, "expires_at")
	maxDev, _ := strconv.Atoi(maxDevStr)
	maxPrn, _ := strconv.Atoi(maxPrnStr)
	expAt, _ := strconv.ParseInt(expStr, 10, 64)

	// Also decode claims directly from adp.<payload>.<sig> token if present
	if apiKey != "" {
		if claims, ok := parseTokenClaims(apiKey); ok {
			if ownerEmail == "" {
				ownerEmail = claims.Email
			}
			if maxDev == 0 {
				maxDev = claims.MaxDevices
			}
			if maxPrn == 0 {
				maxPrn = claims.MaxPrinters
			}
			if expAt == 0 {
				expAt = claims.Exp
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"agent_id":          s.store.GetOrCreateAgentID(ctx),
		"lan_ip":            lanIP,
		"lan_url":           lanURL,
		"relay_url":         relayURL,
		"has_token":         apiKey != "",
		"cloud_connected":   s.cloud.IsConnected(),
		"account": map[string]any{
			"name":         ownerName,
			"email":        ownerEmail,
			"max_devices":  maxDev,
			"max_printers": maxPrn,
			"expires_at":   expAt,
		},
		"printers":          printers,
		"detected_printers": detected,
		"scanning":          scanning,
		"last_scan_at":      lastScanUnix,
		"recent_jobs":       jobs,
		"stations":          stations,
		"clients":           s.listClients(),
	})
}

func (s *Server) handleSaveConfig(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RelayURL string `json:"relay_url"`
		Token    string `json:"token"`
		APIKey   string `json:"api_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid json")
		return
	}
	ctx := r.Context()
	relayURL := strings.TrimRight(strings.TrimSpace(req.RelayURL), "/")
	token := strings.TrimSpace(req.Token)
	if token == "" {
		token = strings.TrimSpace(req.APIKey)
	}

	_ = s.store.SetState(ctx, "relay_url", relayURL)
	if token != "" {
		_ = s.store.SetState(ctx, "api_key", token)
		if claims, ok := parseTokenClaims(token); ok {
			if claims.Email != "" {
				_ = s.store.SetState(ctx, "owner_email", claims.Email)
			}
			if claims.MaxDevices > 0 {
				_ = s.store.SetState(ctx, "max_devices", strconv.Itoa(claims.MaxDevices))
			}
			if claims.MaxPrinters > 0 {
				_ = s.store.SetState(ctx, "max_printers", strconv.Itoa(claims.MaxPrinters))
			}
			_ = s.store.SetState(ctx, "expires_at", strconv.FormatInt(claims.Exp, 10))
		}
	}

	s.cloud.Reconnect()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "saved",
		"relay_url": relayURL,
	})
}

func (s *Server) handleScanPrinters(w http.ResponseWriter, r *http.Request) {
	scanCtx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	detected, err := s.scanner.Scan(scanCtx)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"detected_printers": detected,
	})
}

func (s *Server) handleUpsertPrinter(w http.ResponseWriter, r *http.Request) {
	var m store.PrinterMapping
	if err := json.NewDecoder(r.Body).Decode(&m); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid json")
		return
	}
	m.Alias = strings.TrimSpace(m.Alias)
	m.DriverType = strings.TrimSpace(m.DriverType)
	m.Target = strings.TrimSpace(m.Target)
	if m.Alias == "" || m.DriverType == "" || m.Target == "" {
		writeErr(w, http.StatusBadRequest, "alias, driver_type, and target are required")
		return
	}
	if m.DriverType != "escpos_tcp" && m.DriverType != "escpos_usb" && m.DriverType != "os_raw" {
		writeErr(w, http.StatusBadRequest, "only ESC/POS drivers are supported (escpos_tcp, escpos_usb, os_raw)")
		return
	}
	if m.PaperWidth < 32 || m.PaperWidth > 150 {
		m.PaperWidth = 80
	}
	m.AutoCut = true
	// Enforce max_printers quota from token if configured
	if maxStr, ok, _ := s.store.GetState(r.Context(), "max_printers"); ok && maxStr != "" {
		if maxPrn, err := strconv.Atoi(maxStr); err == nil && maxPrn > 0 {
			if _, exists, _ := s.store.GetPrinterMapping(r.Context(), m.Alias); !exists {
				if all, err := s.store.ListPrinterMappings(r.Context()); err == nil && len(all) >= maxPrn {
					writeErr(w, http.StatusForbidden, fmt.Sprintf("límite alcanzado: tu plan permite hasta %d impresora(s)", maxPrn))
					return
				}
			}
		}
	}

	m.Enabled = true
	if err := s.store.UpsertPrinterMapping(r.Context(), m); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	// Immediately notify server of updated printer list if connected
	go func() {
		probeCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_, _ = s.engine.ProbeAllPrinters(probeCtx)
	}()

	writeJSON(w, http.StatusOK, m)
}

func (s *Server) handleUpdatePrinter(w http.ResponseWriter, r *http.Request) {
	oldAlias := r.PathValue("alias")
	var req struct {
		Alias      string `json:"alias"`
		PaperWidth int    `json:"paper_width"`
		AutoCut    bool   `json:"auto_cut"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid json")
		return
	}
	newAlias := strings.TrimSpace(req.Alias)
	if newAlias == "" {
		newAlias = oldAlias
	}
	updated, err := s.store.UpdatePrinterSettings(r.Context(), oldAlias, newAlias, req.PaperWidth, req.AutoCut)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeletePrinter(w http.ResponseWriter, r *http.Request) {
	alias := r.PathValue("alias")
	if err := s.store.DeletePrinterMapping(r.Context(), alias); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": alias})
}

func (s *Server) handleTestPrint(w http.ResponseWriter, r *http.Request) {
	alias := r.PathValue("alias")
	mapping, ok, err := s.store.GetPrinterMapping(r.Context(), alias)
	if err != nil || !ok {
		writeErr(w, http.StatusNotFound, "printer alias not found")
		return
	}

	jobID := fmt.Sprintf("test-%s-%d", alias, time.Now().UnixNano())
	statusLabel := mapping.LastStatus
	if statusLabel == "" || statusLabel == "unknown" {
		statusLabel = "OK"
	}
	job := printer.BuildTestPrintJob(jobID, alias, mapping.DriverType, mapping.Target, statusLabel, mapping.PaperWidth, mapping.AutoCut)

	res := s.engine.Submit(r.Context(), job)
	if res.Status == "error" {
		writeErr(w, http.StatusUnprocessableEntity, res.Error)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleTestDirect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DriverType string `json:"driver_type"`
		Target     string `json:"target"`
		Label      string `json:"label"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.DriverType == "" || req.Target == "" {
		writeErr(w, http.StatusBadRequest, "driver_type and target are required")
		return
	}
	if err := s.engine.TestDirectPrint(r.Context(), req.DriverType, req.Target, req.Label); err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "printed"})
}

func (s *Server) handleAddStation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name       string `json:"name"`
		DeviceType string `json:"device_type"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid json")
		return
	}
	name := strings.TrimSpace(req.Name)
	devType := strings.TrimSpace(req.DeviceType)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}
	if devType != "pc" && devType != "tablet" && devType != "mobile" {
		devType = "pc"
	}
	// Enforce max_devices quota from token if configured
	if maxStr, ok, _ := s.store.GetState(r.Context(), "max_devices"); ok && maxStr != "" {
		if maxDev, err := strconv.Atoi(maxStr); err == nil && maxDev > 0 {
			if all, err := s.store.ListStations(r.Context()); err == nil && len(all) >= maxDev {
				writeErr(w, http.StatusForbidden, fmt.Sprintf("límite alcanzado: tu plan permite hasta %d equipo(s)", maxDev))
				return
			}
		}
	}

	st := store.Station{
		ID:         fmt.Sprintf("st_%d", time.Now().UnixNano()),
		Name:       name,
		DeviceType: devType,
		CreatedAt:  time.Now().Unix(),
	}
	if err := s.store.AddStation(r.Context(), st); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, st)
}

func (s *Server) handleDeleteStation(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteStation(r.Context(), id); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleLANPing(w http.ResponseWriter, r *http.Request) {
	var req struct {
		StationID string `json:"station_id"`
		DeviceID  string `json:"device_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	stationID := strings.TrimSpace(req.StationID)
	if stationID == "" {
		stationID = strings.TrimSpace(r.Header.Get("X-Station-ID"))
	}
	deviceID := strings.TrimSpace(req.DeviceID)
	if deviceID == "" {
		deviceID = strings.TrimSpace(r.Header.Get("X-Device-ID"))
	}
	if stationID == "" || deviceID == "" {
		writeErr(w, http.StatusBadRequest, "station_id y device_id son obligatorios")
		return
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	_, devModel := detectDeviceFromUA(r.UserAgent())
	st, err := s.store.BindOrVerifyStation(r.Context(), stationID, deviceID, devModel, host)
	if errors.Is(err, store.ErrStationNotFound) {
		writeErr(w, http.StatusForbidden, "este equipo fue eliminado o no existe en AdePrint")
		return
	}
	if errors.Is(err, store.ErrStationBoundToOther) {
		who := st.DeviceModel
		if who == "" {
			who = "otro dispositivo"
		}
		writeErr(w, http.StatusForbidden, fmt.Sprintf("este enlace ya está vinculado a %s. Eliminá el equipo en AdePrint para vincular uno nuevo.", who))
		return
	}

	s.recordClient(r, "lan")
	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "connected",
		"client_ip":    host,
		"station_id":   st.ID,
		"station_name": st.Name,
		"device_type":  st.DeviceType,
		"device_model": st.DeviceModel,
	})
}

func detectDeviceFromUA(ua string) (deviceType, model string) {
	lower := strings.ToLower(ua)
	switch {
	case strings.Contains(lower, "iphone"):
		return "mobile", "iPhone"
	case strings.Contains(lower, "ipad"):
		return "tablet", "iPad"
	case strings.Contains(lower, "android"):
		modelName := extractAndroidModel(ua)
		if strings.Contains(lower, "mobile") {
			if modelName != "" {
				return "mobile", modelName
			}
			return "mobile", "Android"
		}
		if modelName != "" {
			return "tablet", modelName
		}
		return "tablet", "Tablet Android"
	case strings.Contains(lower, "macintosh") || strings.Contains(lower, "mac os x"):
		return "pc", "Mac"
	case strings.Contains(lower, "windows"):
		return "pc", "Windows PC"
	case strings.Contains(lower, "linux"):
		return "pc", "Linux PC"
	default:
		return "pc", "Equipo LAN"
	}
}

func extractAndroidModel(ua string) string {
	// Typical Android UA: "...; Android 14; Pixel 8 Build/..." or "...; Android 13; SM-S918B)..."
	idx := strings.Index(ua, "Android")
	if idx < 0 {
		return ""
	}
	sub := ua[idx:]
	endParen := strings.IndexByte(sub, ')')
	if endParen > 0 {
		sub = sub[:endParen]
	}
	parts := strings.Split(sub, ";")
	if len(parts) < 2 {
		return ""
	}
	raw := strings.TrimSpace(parts[len(parts)-1])
	if bIdx := strings.Index(raw, " Build/"); bIdx > 0 {
		raw = strings.TrimSpace(raw[:bIdx])
	}
	// Chrome UA reduction returns "K" as placeholder model
	if raw == "" || raw == "K" || len(raw) < 2 || len(raw) > 32 {
		return ""
	}
	return raw
}

func (s *Server) handleClientPage(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>AdePrint — Cliente LAN</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f6f8; color: #14161b; padding: 20px; }
    .card { max-width: 440px; margin: 24px auto; background: #fff; border: 1px solid #e6e8ee; border-radius: 16px; padding: 22px; box-shadow: 0 8px 24px rgba(15,23,42,.06); }
    .top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
    h1 { margin: 0; font-size: 18px; }
    .pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #ecfdf3; color: #15803d; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #16a34a; }
    label { display: block; font-size: 12px; font-weight: 600; color: #525866; margin: 12px 0 5px; }
    select, textarea { width: 100%; padding: 10px; border-radius: 10px; border: 1px solid #d3d7e0; font-family: inherit; font-size: 13.5px; }
    .tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 12px 0 6px; }
    .tab { padding: 8px 6px; border: 1px solid #d3d7e0; border-radius: 9px; background: #f9fafb; color: #525866; font-size: 12px; font-weight: 600; cursor: pointer; margin: 0; }
    .tab.active { background: #181a1f; color: #fff; border-color: #181a1f; }
    .pane { display: none; }
    .pane.active { display: block; }
    input[type="url"], input[type="file"] { width: 100%; padding: 10px; border-radius: 10px; border: 1px solid #d3d7e0; font-family: inherit; font-size: 13px; background: #fff; }
    button.primary { margin-top: 14px; width: 100%; padding: 11px; border: none; border-radius: 10px; background: #181a1f; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    button.primary:disabled { opacity: .5; }
    .msg { margin-top: 12px; font-size: 12.5px; color: #525866; text-align: center; }
    .msg.ok { color: #15803d; }
    .msg.err { color: #dc2626; }
  </style>
</head>
<body>
  <div class="card">
    <div class="top">
      <h1>AdePrint · Cliente LAN</h1>
      <span class="pill" id="status-pill"><span class="dot" id="status-dot"></span><span id="status-text">Verificando...</span></span>
    </div>
    <p id="device-info" style="margin:0 0 10px;font-size:13px;color:#525866;">Verificando vinculación con AdePrint...</p>
    <label for="printer">Impresora destino</label>
    <select id="printer"><option value="">Cargando impresoras...</option></select>

    <div class="tabs">
      <button type="button" class="tab active" data-mode="text">Texto</button>
      <button type="button" class="tab" data-mode="url">URL (PDF/Img)</button>
      <button type="button" class="tab" data-mode="file">Subir PDF/Img</button>
    </div>

    <div class="pane active" id="pane-text">
      <label for="text">Texto</label>
      <textarea id="text" rows="4">PRUEBA DESDE EQUIPO EN RED LAN
AdePrint v6.0 - Conexion directa OK</textarea>
    </div>

    <div class="pane" id="pane-url">
      <label for="url-input">URL directa de PDF o Imagen</label>
      <input type="url" id="url-input" placeholder="https://ejemplo.com/documento.pdf" />
    </div>

    <div class="pane" id="pane-file">
      <label for="file-input">Archivo PDF o Imagen (PNG / JPG)</label>
      <input type="file" id="file-input" accept=".pdf,image/png,image/jpeg,image/gif" />
    </div>

    <button class="primary" id="send-btn" disabled>Imprimir ahora</button>
    <div id="msg" class="msg"></div>
  </div>
  <script>
    const params = new URLSearchParams(location.search);
    const stationId = params.get('station') || '';
    let stationName = params.get('name') || '';
    let mode = 'text';
    let deviceId = localStorage.getItem('adeprint_device_id') || '';
    if (!deviceId) {
      deviceId = 'dev_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
      localStorage.setItem('adeprint_device_id', deviceId);
    }
    let boundOk = false;

    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('pane-' + mode).classList.add('active');
      });
    });

    function setBlocked(reason) {
      boundOk = false;
      document.getElementById('send-btn').disabled = true;
      const pill = document.getElementById('status-pill');
      pill.style.background = '#fef2f2';
      pill.style.color = '#dc2626';
      document.getElementById('status-dot').style.background = '#dc2626';
      document.getElementById('status-text').textContent = 'Bloqueado';
      const info = document.getElementById('device-info');
      info.style.color = '#dc2626';
      info.textContent = reason;
    }

    async function ping() {
      if (!stationId) {
        setBlocked('Enlace inválido: pedí el enlace de vinculación desde AdePrint.');
        return;
      }
      try {
        const res = await fetch('/api/lan/ping', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Station-ID': stationId, 'X-Device-ID': deviceId },
          body: JSON.stringify({ station_id: stationId, device_id: deviceId })
        });
        const info = await res.json();
        if (!res.ok) {
          setBlocked(info.error || 'Dispositivo no autorizado');
          return;
        }
        boundOk = true;
        if (info.station_name) stationName = info.station_name;
        document.getElementById('status-text').textContent = 'Vinculado';
        document.getElementById('device-info').textContent =
          'Equipo: ' + stationName + ' (' + (info.device_model || 'Dispositivo') + (info.client_ip ? ' · ' + info.client_ip : '') + ')';
        if (document.getElementById('printer').value) {
          document.getElementById('send-btn').disabled = false;
        }
      } catch {
        setBlocked('No se pudo conectar con AdePrint en la red local.');
      }
    }
    async function loadPrinters() {
      const sel = document.getElementById('printer');
      try {
        const res = await fetch('/printers');
        const data = await res.json();
        const list = data.printers || [];
        if (!list.length) {
          sel.innerHTML = '<option value="">Sin impresoras conectadas en AdePrint</option>';
          document.getElementById('send-btn').disabled = true;
          return;
        }
        sel.innerHTML = list.map(p => '<option value="' + p.alias + '">' + p.alias + ' (' + p.paper_width + 'mm)</option>').join('');
        if (boundOk) document.getElementById('send-btn').disabled = false;
      } catch {
        sel.innerHTML = '<option value="">Error al cargar impresoras</option>';
      }
    }
    document.getElementById('send-btn').addEventListener('click', async () => {
      if (!boundOk) return;
      const alias = document.getElementById('printer').value;
      const msg = document.getElementById('msg');
      if (!alias) return;
      msg.className = 'msg';
      msg.textContent = 'Procesando e imprimiendo...';
      try {
        let res;
        if (mode === 'file') {
          const f = document.getElementById('file-input').files[0];
          if (!f) throw new Error('Seleccioná un archivo PDF o imagen');
          const fd = new FormData();
          fd.append('printer_alias', alias);
          fd.append('source', stationName);
          fd.append('file', f);
          res = await fetch('/print', {
            method: 'POST',
            headers: { 'X-Station-ID': stationId, 'X-Device-ID': deviceId },
            body: fd
          });
        } else {
          const body = {
            printer_alias: alias,
            source: stationName
          };
          if (mode === 'url') {
            body.url = document.getElementById('url-input').value.trim();
            if (!body.url) throw new Error('Pegá una URL de PDF o imagen');
          } else {
            body.payload = document.getElementById('text').value + '\nEquipo: ' + stationName + '\n';
          }
          res = await fetch('/print', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Station-ID': stationId, 'X-Device-ID': deviceId },
            body: JSON.stringify(body)
          });
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Error');
        msg.className = 'msg ok';
        msg.textContent = 'Impreso correctamente (' + data.status + ')';
        ping();
      } catch (e) {
        msg.className = 'msg err';
        msg.textContent = 'Error: ' + e.message;
      }
    });
    ping().then(loadPrinters);
    setInterval(ping, 15000);
  </script>
</body>
</html>`))
}

func (s *Server) handlePOSSDK(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	_, _ = w.Write([]byte(`// AdePrint SDK v6.0 — Prioridad LAN siempre, fallback Nube solo si está configurado
(function (w) {
  let cfg = { lanUrl: '', relayUrl: '', agentId: '', stationId: '' };
  w.AdePrint = {
    init(options = {}) {
      cfg = { ...cfg, ...options };
    },
    async print({ printer = '', printer_alias = '', url = '', payload = '', format = '', copies = 1, cut } = {}) {
      const alias = printer || printer_alias;
      const body = JSON.stringify({
        agent_id: cfg.agentId || undefined,
        printer_alias: alias,
        url: url || undefined,
        payload: payload || undefined,
        format: format || undefined,
        copies,
        ...(typeof cut === 'boolean' ? { cut } : {}),
      });
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.stationId) headers['X-Station-ID'] = cfg.stationId;
      const devId = w.localStorage ? localStorage.getItem('adeprint_device_id') : '';
      if (devId) headers['X-Device-ID'] = devId;

      const post = async (base, ms, isLocal) => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), ms);
        try {
          const o = { method: 'POST', headers, body, signal: ctrl.signal };
          if (isLocal) o.targetAddressSpace = 'local';
          const r = await fetch(base.replace(/\/$/, '') + '/print', o);
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
          return data;
        } finally { clearTimeout(t); }
      };

      // 1. Misma PC (2 ms, sin internet)
      try { return await post('http://127.0.0.1:7777', 700, true); } catch {}

      // 2. Red LAN directa (Prioridad principal)
      if (cfg.lanUrl) {
        try { return await post(cfg.lanUrl, 1500, true); } catch {}
      }

      // 3. Fallback Nube (solo si tiene plan/relayUrl configurado)
      if (!cfg.relayUrl) {
        throw new Error('AdePrint no accesible en red local y sin servidor nube configurado');
      }
      return await post(cfg.relayUrl, 20000, false);
    },
  };
})(window);
`))
}

func withLANHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
		} else {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key, X-Device-Token, X-Station-ID, X-Device-ID, Access-Control-Request-Private-Network")
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
		next.ServeHTTP(w, r)
	})
}

func loopbackOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isLoopbackRequest(r) {
			http.Error(w, "forbidden: local config UI is restricted to localhost", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isLoopbackRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

type tokenClaims struct {
	UID         string `json:"uid"`
	Email       string `json:"email"`
	MaxDevices  int    `json:"max_devices"`
	MaxPrinters int    `json:"max_printers"`
	Exp         int64  `json:"exp"`
}

func parseTokenClaims(rawToken string) (tokenClaims, bool) {
	parts := strings.Split(strings.TrimSpace(rawToken), ".")
	if len(parts) != 3 || parts[0] != "adp" {
		return tokenClaims{}, false
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return tokenClaims{}, false
	}
	var c tokenClaims
	if err := json.Unmarshal(b, &c); err != nil {
		return tokenClaims{}, false
	}
	return c, true
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

var (
	ErrDuplicateJob        = errors.New("job already printed or in progress")
	ErrStationNotFound     = errors.New("equipo no registrado en AdePrint")
	ErrStationBoundToOther = errors.New("este equipo ya está vinculado a otro dispositivo")
	ErrDeviceQuotaExceeded = errors.New("límite de equipos alcanzado")
	ErrDeviceCloned        = errors.New("dispositivo clonado o no coincide con el equipo original")
)

const maxInMemoryJobs = 200

type PrinterMapping struct {
	Alias      string `json:"alias"`
	DriverType string `json:"driver_type"` // escpos_tcp | escpos_usb | os_raw
	Target     string `json:"target"`      // ip:9100 | /dev/usb/lp0 | \\?\usb#... | OS queue
	PaperWidth int    `json:"paper_width"` // 58 | 80
	AutoCut    bool   `json:"auto_cut"`
	Enabled    bool   `json:"enabled"`
	LastStatus string `json:"last_status"`
	LastDetail string `json:"last_detail"`
	UpdatedAt  int64  `json:"updated_at"`
}

type PrintJobRecord struct {
	JobID        string `json:"job_id"`
	PrinterAlias string `json:"printer_alias"`
	Source       string `json:"source"`
	Status       string `json:"status"`
	ErrorMsg     string `json:"error_msg"`
	ExpiresAt    int64  `json:"expires_at"`
	CreatedAt    int64  `json:"created_at"`
	PrintedAt    int64  `json:"printed_at"`
}

type Station struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	DeviceType    string `json:"device_type"` // pc | tablet | mobile
	DeviceModel   string `json:"device_model,omitempty"`
	BoundDeviceID string `json:"bound_device_id,omitempty"`
	MAC           string `json:"mac,omitempty"`
	LastIP        string `json:"last_ip,omitempty"`
	LastSeen      int64  `json:"last_seen,omitempty"`
	CreatedAt     int64  `json:"created_at"`
}

type persistedConfig struct {
	State    map[string]string         `json:"state"`
	Printers map[string]PrinterMapping `json:"printers"`
	Stations []Station                 `json:"stations"`
}

// Store persists lightweight configuration atomically to config.json and keeps
// recent print jobs / deduplication in memory (zero SQLite, zero disk bloat).
type Store struct {
	path string

	mu       sync.RWMutex
	state    map[string]string
	printers map[string]PrinterMapping
	stations []Station

	// In-memory job history & deduplication
	jobsByID map[string]*PrintJobRecord
	jobOrder []string // newest last
}

// Open loads config.json from path (or runs purely in-memory if path == "" or ":memory:").
func Open(path string) (*Store, error) {
	s := &Store{
		path:     path,
		state:    make(map[string]string),
		printers: make(map[string]PrinterMapping),
		jobsByID: make(map[string]*PrintJobRecord),
	}

	if path == "" || path == ":memory:" {
		return s, nil
	}

	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create config dir: %w", err)
		}
	}

	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read config %s: %w", path, err)
	}

	var cfg persistedConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("parse config %s: %w", path, err)
	}
	if cfg.State != nil {
		s.state = cfg.State
	}
	if cfg.Printers != nil {
		s.printers = cfg.Printers
	}
	s.stations = cfg.Stations
	return s, nil
}

func (s *Store) Close() error {
	return nil
}

// saveLocked writes config.json atomically (temp file + rename). Caller must hold s.mu.
func (s *Store) saveLocked() error {
	if s.path == "" || s.path == ":memory:" {
		return nil
	}
	cfg := persistedConfig{
		State:    s.state,
		Printers: s.printers,
		Stations: s.stations,
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *Store) SetState(_ context.Context, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state[key] = value
	return s.saveLocked()
}

func (s *Store) GetState(_ context.Context, key string) (string, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.state[key]
	return v, ok, nil
}

// GetOrCreateAgentID returns the persistent unique agent_id (e.g. ag_7f3a9c12)
// stored in config.json, creating it once on first run.
func (s *Store) GetOrCreateAgentID(_ context.Context) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id := s.state["agent_id"]; id != "" {
		return id
	}
	var b [4]byte
	_, _ = rand.Read(b[:])
	id := "ag_" + hex.EncodeToString(b[:])
	s.state["agent_id"] = id
	_ = s.saveLocked()
	return id
}

func (s *Store) UpsertPrinterMapping(_ context.Context, m PrinterMapping) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m.PaperWidth == 0 {
		m.PaperWidth = 80
	}
	if m.LastStatus == "" {
		if prev, ok := s.printers[m.Alias]; ok && prev.LastStatus != "" {
			m.LastStatus = prev.LastStatus
			m.LastDetail = prev.LastDetail
		} else {
			m.LastStatus = "unknown"
		}
	}
	m.UpdatedAt = time.Now().Unix()
	s.printers[m.Alias] = m
	return s.saveLocked()
}

func (s *Store) UpdatePrinterSettings(_ context.Context, oldAlias, newAlias string, paperWidth int, autoCut bool) (PrinterMapping, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	m, ok := s.printers[oldAlias]
	if !ok {
		return PrinterMapping{}, fmt.Errorf("printer %q not found", oldAlias)
	}
	if newAlias == "" {
		newAlias = oldAlias
	}
	if newAlias != oldAlias {
		if _, exists := s.printers[newAlias]; exists {
			return PrinterMapping{}, fmt.Errorf("alias %q already exists", newAlias)
		}
		delete(s.printers, oldAlias)
		m.Alias = newAlias
	}
	if paperWidth < 32 || paperWidth > 150 {
		paperWidth = 80
	}
	m.PaperWidth = paperWidth
	m.AutoCut = autoCut
	m.UpdatedAt = time.Now().Unix()
	s.printers[m.Alias] = m
	return m, s.saveLocked()
}

func (s *Store) DeletePrinterMapping(_ context.Context, alias string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.printers, alias)
	return s.saveLocked()
}

func (s *Store) GetPrinterMapping(_ context.Context, alias string) (PrinterMapping, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, ok := s.printers[alias]
	return m, ok, nil
}

func (s *Store) ListPrinterMappings(_ context.Context) ([]PrinterMapping, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]PrinterMapping, 0, len(s.printers))
	for _, m := range s.printers {
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Alias < out[j].Alias
	})
	return out, nil
}

// UpdatePrinterHealth updates live printer status in memory without hammering disk.
func (s *Store) UpdatePrinterHealth(_ context.Context, alias, status, detail string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.printers[alias]
	if !ok {
		return nil
	}
	m.LastStatus = status
	m.LastDetail = detail
	m.UpdatedAt = time.Now().Unix()
	s.printers[alias] = m
	return nil
}

func (s *Store) ReserveJob(_ context.Context, rec PrintJobRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, ok := s.jobsByID[rec.JobID]; ok {
		if existing.Status == "printed" || existing.Status == "printing" || existing.Status == "queued" {
			return ErrDuplicateJob
		}
		existing.Status = rec.Status
		existing.ErrorMsg = ""
		existing.ExpiresAt = rec.ExpiresAt
		return nil
	}

	if rec.CreatedAt == 0 {
		rec.CreatedAt = time.Now().Unix()
	}
	cp := rec
	s.jobsByID[rec.JobID] = &cp
	s.jobOrder = append(s.jobOrder, rec.JobID)

	// Evict oldest jobs beyond maxInMemoryJobs
	for len(s.jobOrder) > maxInMemoryJobs {
		oldest := s.jobOrder[0]
		s.jobOrder = s.jobOrder[1:]
		delete(s.jobsByID, oldest)
	}
	return nil
}

func (s *Store) MarkJobResult(_ context.Context, jobID, status, errMsg string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.jobsByID[jobID]
	if !ok {
		return nil
	}
	rec.Status = status
	rec.ErrorMsg = errMsg
	if status == "printed" {
		rec.PrintedAt = time.Now().Unix()
	}
	return nil
}

func (s *Store) ListRecentJobs(_ context.Context, limit int) ([]PrintJobRecord, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if limit <= 0 {
		limit = 25
	}
	n := len(s.jobOrder)
	if n == 0 {
		return nil, nil
	}
	if limit > n {
		limit = n
	}
	out := make([]PrintJobRecord, 0, limit)
	for i := n - 1; i >= n-limit; i-- {
		if rec, ok := s.jobsByID[s.jobOrder[i]]; ok {
			out = append(out, *rec)
		}
	}
	return out, nil
}

func (s *Store) AddStation(_ context.Context, st Station) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if st.CreatedAt == 0 {
		st.CreatedAt = time.Now().Unix()
	}
	s.stations = append(s.stations, st)
	return s.saveLocked()
}

func (s *Store) DeleteStation(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	filtered := s.stations[:0]
	for _, st := range s.stations {
		if st.ID != id {
			filtered = append(filtered, st)
		}
	}
	s.stations = filtered
	return s.saveLocked()
}

// BindOrVerifyStation enforces strict 1-to-1 device binding per station:
// - The first device to open the station's link binds ("marries") to it permanently.
// - Any other device trying to use the same station_id is rejected with ErrStationBoundToOther.
func (s *Store) BindOrVerifyStation(_ context.Context, stationID, deviceID, deviceModel, ip string) (Station, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().Unix()

	for i := range s.stations {
		if s.stations[i].ID != stationID {
			continue
		}
		if s.stations[i].BoundDeviceID == "" {
			// First-time binding: lock this station to this specific device
			s.stations[i].BoundDeviceID = deviceID
			if deviceModel != "" {
				s.stations[i].DeviceModel = deviceModel
			}
			s.stations[i].LastIP = ip
			s.stations[i].LastSeen = now
			_ = s.saveLocked()
			return s.stations[i], nil
		}
		if s.stations[i].BoundDeviceID != deviceID {
			return s.stations[i], ErrStationBoundToOther
		}
		// Same bound device returning
		s.stations[i].LastIP = ip
		s.stations[i].LastSeen = now
		if s.stations[i].DeviceModel == "" && deviceModel != "" {
			s.stations[i].DeviceModel = deviceModel
		}
		return s.stations[i], nil
	}
	return Station{}, ErrStationNotFound
}

// AutoRegisterOrVerifyDevice unifies LAN (hardware MAC via ARP) and 4G/Cloud (device_id + anti-clone):
// - On LAN with MAC: hardware MAC is authoritative; cloning the same device_id onto another MAC returns ErrDeviceCloned.
// - On 4G/Cloud (no MAC): binds by device_id and rejects platform switches or simultaneous different IPs (<60s).
// - New devices auto-register until maxDevices is reached, then return ErrDeviceQuotaExceeded.
func (s *Store) AutoRegisterOrVerifyDevice(_ context.Context, deviceID, mac, deviceName, deviceType, deviceModel, ip string, maxDevices int) (Station, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().Unix()

	// 1. On LAN with hardware MAC: match by MAC first (survives DHCP IP changes)
	if mac != "" {
		for i := range s.stations {
			if s.stations[i].MAC == mac {
				s.stations[i].LastIP = ip
				s.stations[i].LastSeen = now
				if s.stations[i].BoundDeviceID == "" && deviceID != "" {
					s.stations[i].BoundDeviceID = deviceID
					_ = s.saveLocked()
				}
				if s.stations[i].DeviceModel == "" && deviceModel != "" {
					s.stations[i].DeviceModel = deviceModel
				}
				return s.stations[i], nil
			}
		}
	}

	// 2. Match by deviceID (handles returning 4G/Cloud devices & first LAN visit of a 4G device)
	if deviceID != "" {
		for i := range s.stations {
			if s.stations[i].BoundDeviceID != deviceID {
				continue
			}
			// Anti-clone on LAN: same device_id appearing from a different physical MAC
			if mac != "" {
				if s.stations[i].MAC != "" && s.stations[i].MAC != mac {
					return s.stations[i], ErrDeviceCloned
				}
				if s.stations[i].MAC == "" {
					s.stations[i].MAC = mac
					_ = s.saveLocked()
				}
			} else {
				// Anti-clone on 4G/Cloud: platform mismatch or simultaneous different public IP (<60s)
				if isPlatformConflict(s.stations[i].DeviceModel, deviceModel) {
					return s.stations[i], ErrDeviceCloned
				}
				if s.stations[i].LastIP != "" && ip != "" && s.stations[i].LastIP != ip && (now-s.stations[i].LastSeen) < 60 {
					return s.stations[i], ErrDeviceCloned
				}
			}
			s.stations[i].LastIP = ip
			s.stations[i].LastSeen = now
			if s.stations[i].DeviceModel == "" && deviceModel != "" {
				s.stations[i].DeviceModel = deviceModel
			}
			return s.stations[i], nil
		}
	}

	// 3. New device: enforce maxDevices quota
	if maxDevices > 0 && len(s.stations) >= maxDevices {
		return Station{}, ErrDeviceQuotaExceeded
	}

	if deviceType == "" {
		deviceType = "pc"
	}
	name := deviceName
	if name == "" {
		if deviceID != "" && len(deviceID) <= 32 {
			name = deviceID
		} else if deviceModel != "" && deviceModel != "Equipo LAN" && deviceModel != "Dispositivo" {
			name = fmt.Sprintf("%s #%d", deviceModel, len(s.stations)+1)
		} else {
			name = fmt.Sprintf("Equipo #%d", len(s.stations)+1)
		}
	}
	boundID := deviceID
	if boundID == "" && mac != "" {
		boundID = "mac:" + mac
	}

	st := Station{
		ID:            fmt.Sprintf("st_%d", time.Now().UnixNano()),
		Name:          name,
		DeviceType:    deviceType,
		BoundDeviceID: boundID,
		MAC:           mac,
		DeviceModel:   deviceModel,
		LastIP:        ip,
		LastSeen:      now,
		CreatedAt:     now,
	}
	s.stations = append(s.stations, st)
	if err := s.saveLocked(); err != nil {
		return Station{}, err
	}
	return st, nil
}

func isPlatformConflict(registered, incoming string) bool {
	if registered == "" || incoming == "" {
		return false
	}
	if registered == "Dispositivo" || registered == "Equipo LAN" || incoming == "Dispositivo" || incoming == "Equipo LAN" {
		return false
	}
	return registered != incoming
}

func (s *Store) TouchStation(_ context.Context, id, ip string) {
	if id == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().Unix()
	for i := range s.stations {
		if s.stations[i].ID == id {
			s.stations[i].LastIP = ip
			s.stations[i].LastSeen = now
			return
		}
	}
}

func (s *Store) ListStations(_ context.Context) ([]Station, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Station, len(s.stations))
	copy(out, s.stations)
	return out, nil
}

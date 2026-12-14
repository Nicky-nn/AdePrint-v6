package cloud

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/adeprint/adeprint/agent/internal/discovery"
	"github.com/adeprint/adeprint/agent/internal/printer"
	"github.com/adeprint/adeprint/agent/internal/store"
	"github.com/gorilla/websocket"
)

type wsEnvelope struct {
	Type        string                  `json:"type"`
	RequestID   string                  `json:"request_id,omitempty"`
	Job         *printer.PrintJob       `json:"job,omitempty"`
	JobID       string                  `json:"job_id,omitempty"`
	Status      string                  `json:"status,omitempty"`
	Error       string                  `json:"error,omitempty"`
	Printers    []printer.PrinterHealth `json:"printers,omitempty"`
	LanIP       string                  `json:"lan_ip,omitempty"`
	LanPort     int                     `json:"lan_port,omitempty"`
	UserName    string                  `json:"user_name,omitempty"`
	UserEmail   string                  `json:"user_email,omitempty"`
	MaxDevices  int                     `json:"max_devices,omitempty"`
	MaxPrinters int                     `json:"max_printers,omitempty"`
	ExpiresAt   int64                   `json:"expires_at,omitempty"`
	Report      *printer.JobReport      `json:"report,omitempty"`
	StationID   string                  `json:"station_id,omitempty"`
	DeviceID    string                  `json:"device_id,omitempty"`
	UserAgent   string                  `json:"user_agent,omitempty"`
	ClientIP    string                  `json:"client_ip,omitempty"`
	PanelTest   bool                    `json:"panel_test,omitempty"`
	OK          bool                    `json:"ok,omitempty"`
	StationName string                  `json:"station_name,omitempty"`
	DeviceModel string                  `json:"device_model,omitempty"`
}

// Client maintains the optional WebSocket relay tunnel to the central server
// so mobile/Safari clients that cannot reach the LAN directly can still print.
type Client struct {
	store  *store.Store
	engine *printer.Engine
	port   int

	connected atomic.Bool

	writeMu sync.Mutex
	wsConn  *websocket.Conn

	reconnectCh chan struct{}
}

func NewClient(st *store.Store, engine *printer.Engine, lanPort int) *Client {
	if lanPort <= 0 {
		lanPort = 7777
	}
	return &Client{
		store:       st,
		engine:      engine,
		port:        lanPort,
		reconnectCh: make(chan struct{}, 1),
	}
}

func (c *Client) IsConnected() bool {
	return c.connected.Load()
}

// Reconnect forces the WebSocket loop to drop any existing connection and reconnect immediately.
func (c *Client) Reconnect() {
	c.writeMu.Lock()
	if c.wsConn != nil {
		_ = c.wsConn.Close()
	}
	c.writeMu.Unlock()

	select {
	case c.reconnectCh <- struct{}{}:
	default:
	}
}

// RunWebSocketLoop keeps the agent connected to /ws on the server whenever server_url & api_key are set.
func (c *Client) RunWebSocketLoop(ctx context.Context) {
	backoff := 2 * time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		apiKey, _, _ := c.store.GetState(ctx, "api_key")
		relayURL, _, _ := c.store.GetState(ctx, "relay_url")

		if relayURL == "" {
			c.connected.Store(false)
			select {
			case <-ctx.Done():
				return
			case <-c.reconnectCh:
				backoff = 2 * time.Second
			case <-time.After(3 * time.Second):
			}
			continue
		}

		err := c.connectAndServeWS(ctx, relayURL, apiKey)
		c.connected.Store(false)
		if err != nil && ctx.Err() == nil {
			log.Printf("[cloud-ws] disconnected: %v (retrying in %s)", err, backoff)
		}

		select {
		case <-ctx.Done():
			return
		case <-c.reconnectCh:
			backoff = 2 * time.Second
		case <-time.After(backoff):
			if backoff < 30*time.Second {
				backoff *= 2
			}
		}
	}
}

func (c *Client) connectAndServeWS(ctx context.Context, relayURL, apiKey string) error {
	agentID := c.store.GetOrCreateAgentID(ctx)
	wsURL, err := toWebSocketURL(relayURL, agentID)
	if err != nil {
		return err
	}

	hdr := http.Header{}
	hdr.Set("X-Agent-ID", agentID)
	if apiKey != "" {
		hdr.Set("X-API-Key", apiKey)
	}

	dialCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	conn, _, err := websocket.DefaultDialer.DialContext(dialCtx, wsURL, hdr)
	if err != nil {
		// Fallback to Cloudflare 1.1.1.1 DNS in case the OS/ISP DNS has stale records
		fbDialer := *websocket.DefaultDialer
		fbDialer.NetDialContext = (&net.Dialer{
			Timeout: 8 * time.Second,
			Resolver: &net.Resolver{
				PreferGo: true,
				Dial: func(rctx context.Context, network, _ string) (net.Conn, error) {
					d := net.Dialer{Timeout: 3 * time.Second}
					return d.DialContext(rctx, "udp", "1.1.1.1:53")
				},
			},
		}).DialContext
		fbCtx, fbCancel := context.WithTimeout(ctx, 10*time.Second)
		defer fbCancel()
		if fbConn, _, fbErr := fbDialer.DialContext(fbCtx, wsURL, hdr); fbErr == nil {
			conn = fbConn
			err = nil
		}
	}
	if err != nil {
		return err
	}

	c.writeMu.Lock()
	c.wsConn = conn
	c.writeMu.Unlock()
	c.connected.Store(true)
	log.Printf("[cloud-ws] connected to %s", wsURL)

	defer func() {
		c.writeMu.Lock()
		c.wsConn = nil
		c.writeMu.Unlock()
		_ = conn.Close()
		c.connected.Store(false)
	}()

	// Periodically report LAN IP and printer status to the server.
	stopReport := make(chan struct{})
	defer close(stopReport)
	go func() {
		sendReport := func() {
			if ip := discovery.GetLocalLANIP(); ip != "" {
				_ = c.writeWSJSON(wsEnvelope{
					Type:    "lan_info",
					LanIP:   ip,
					LanPort: c.port,
				})
			}
			if reports, err := c.engine.ProbeAllPrinters(ctx); err == nil && len(reports) > 0 {
				_ = c.SendPrinterStatus(reports)
			}
		}
		sendReport()
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopReport:
				return
			case <-ticker.C:
				sendReport()
			}
		}
	}()

	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-stopReport:
		}
	}()

	for {
		var env wsEnvelope
		if err := conn.ReadJSON(&env); err != nil {
			return err
		}
		if env.Type == "welcome" {
			if env.UserName != "" {
				_ = c.store.SetState(ctx, "owner_name", env.UserName)
			}
			if env.UserEmail != "" {
				_ = c.store.SetState(ctx, "owner_email", env.UserEmail)
			}
			if env.MaxDevices > 0 {
				_ = c.store.SetState(ctx, "max_devices", strconv.Itoa(env.MaxDevices))
			}
			if env.MaxPrinters > 0 {
				_ = c.store.SetState(ctx, "max_printers", strconv.Itoa(env.MaxPrinters))
			}
			if env.ExpiresAt > 0 {
				_ = c.store.SetState(ctx, "expires_at", strconv.FormatInt(env.ExpiresAt, 10))
			}
			log.Printf("[cloud-ws] authenticated as %s (max_devices=%d, max_printers=%d)", env.UserName, env.MaxDevices, env.MaxPrinters)
			continue
		}
		if env.Type == "station_verify" {
			reqID := env.RequestID
			devModel := detectModelFromUA(env.UserAgent)
			st, err := c.store.BindOrVerifyStation(ctx, env.StationID, env.DeviceID, devModel, env.ClientIP)
			ack := wsEnvelope{
				Type:      "station_verify_ack",
				RequestID: reqID,
			}
			if errors.Is(err, store.ErrStationNotFound) {
				ack.OK = false
				ack.Error = "este equipo fue eliminado o no existe en AdePrint"
			} else if errors.Is(err, store.ErrStationBoundToOther) {
				who := st.DeviceModel
				if who == "" {
					who = "otro dispositivo"
				}
				ack.OK = false
				ack.Error = fmt.Sprintf("este enlace ya está vinculado a %s. Eliminá el equipo en AdePrint para cambiarlo.", who)
			} else if err != nil {
				ack.OK = false
				ack.Error = err.Error()
			} else {
				ack.OK = true
				ack.StationName = st.Name
				ack.DeviceModel = st.DeviceModel
			}
			_ = c.writeWSJSON(ack)
			continue
		}
		if env.Type == "print_job" && env.Job != nil {
			job := *env.Job
			reqID := env.RequestID
			if !env.PanelTest {
				devID := strings.TrimSpace(env.DeviceID)
				stID := strings.TrimSpace(env.StationID)
				if devID == "" {
					_ = c.writeWSJSON(wsEnvelope{
						Type:      "print_ack",
						RequestID: reqID,
						JobID:     job.JobID,
						Status:    "error",
						Error:     "device_id es obligatorio para identificar el equipo",
					})
					continue
				}
				devModel := detectModelFromUA(env.UserAgent)
				devType := detectTypeFromUA(env.UserAgent)
				var st store.Station
				var err error
				if stID != "" {
					st, err = c.store.BindOrVerifyStation(ctx, stID, devID, devModel, env.ClientIP)
				} else {
					maxDev := 0
					if maxStr, ok, _ := c.store.GetState(ctx, "max_devices"); ok && maxStr != "" {
						maxDev, _ = strconv.Atoi(maxStr)
					}
					srcName := job.Source
					if srcName == "cloud" || srcName == "web" || srcName == env.ClientIP {
						srcName = ""
					}
					st, err = c.store.AutoRegisterOrVerifyDevice(ctx, devID, "", srcName, devType, devModel, env.ClientIP, maxDev)
				}
				if err != nil {
					msg := "dispositivo no autorizado"
					if errors.Is(err, store.ErrStationNotFound) {
						msg = "equipo no registrado en AdePrint"
					} else if errors.Is(err, store.ErrStationBoundToOther) {
						msg = fmt.Sprintf("este enlace ya está vinculado a otro dispositivo (%s)", st.DeviceModel)
					} else if errors.Is(err, store.ErrDeviceCloned) {
						msg = "dispositivo clonado: este device_id pertenece a otro equipo o está activo en otra ubicación"
					} else if errors.Is(err, store.ErrDeviceQuotaExceeded) {
						maxStr, _, _ := c.store.GetState(ctx, "max_devices")
						msg = fmt.Sprintf("límite alcanzado: tu plan permite hasta %s equipo(s). Eliminá uno en AdePrint para liberar cupo.", maxStr)
					}
					_ = c.writeWSJSON(wsEnvelope{
						Type:      "print_ack",
						RequestID: reqID,
						JobID:     job.JobID,
						Status:    "error",
						Error:     msg,
					})
					continue
				}
				if job.Source == "" || job.Source == "cloud" || job.Source == "web" {
					job.Source = st.Name
				}
			}
			if job.Source == "" {
				job.Source = "cloud"
			}
			if job.JobID == "" {
				job.JobID = fmt.Sprintf("cloud-%d", time.Now().UnixNano())
			}
			if job.PrinterAlias == "" {
				if list, err := c.store.ListPrinterMappings(ctx); err == nil {
					for _, p := range list {
						if p.Enabled {
							job.PrinterAlias = p.Alias
							break
						}
					}
				}
			}
			go func() {
				res := c.engine.Submit(ctx, job)
				_ = c.writeWSJSON(wsEnvelope{
					Type:      "print_ack",
					RequestID: reqID,
					JobID:     res.JobID,
					Status:    res.Status,
					Error:     res.Error,
				})
			}()
		}
	}
}

func (c *Client) SendPrinterStatus(reports []printer.PrinterHealth) error {
	return c.writeWSJSON(wsEnvelope{
		Type:     "printer_status",
		Printers: reports,
	})
}

func (c *Client) SendJobReport(rep printer.JobReport) error {
	return c.writeWSJSON(wsEnvelope{
		Type:   "job_report",
		Report: &rep,
	})
}

func (c *Client) writeWSJSON(v any) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if c.wsConn == nil {
		return fmt.Errorf("websocket not connected")
	}
	_ = c.wsConn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	return c.wsConn.WriteJSON(v)
}

func detectModelFromUA(ua string) string {
	lower := strings.ToLower(ua)
	switch {
	case strings.Contains(lower, "iphone"):
		return "iPhone"
	case strings.Contains(lower, "ipad"):
		return "iPad"
	case strings.Contains(lower, "android"):
		if strings.Contains(lower, "mobile") {
			return "Android"
		}
		return "Tablet Android"
	case strings.Contains(lower, "macintosh"):
		return "Mac"
	case strings.Contains(lower, "windows"):
		return "Windows PC"
	case strings.Contains(lower, "linux"):
		return "Linux PC"
	default:
		return "Dispositivo"
	}
}

func detectTypeFromUA(ua string) string {
	lower := strings.ToLower(ua)
	switch {
	case strings.Contains(lower, "iphone") || (strings.Contains(lower, "android") && strings.Contains(lower, "mobile")):
		return "mobile"
	case strings.Contains(lower, "ipad") || strings.Contains(lower, "android"):
		return "tablet"
	default:
		return "pc"
	}
}

func toWebSocketURL(httpURL, agentID string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(httpURL))
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "https":
		u.Scheme = "wss"
	case "http":
		u.Scheme = "ws"
	case "ws", "wss":
	default:
		u.Scheme = "wss"
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/ws"
	if agentID != "" {
		q := u.Query()
		q.Set("agent_id", agentID)
		u.RawQuery = q.Encode()
	}
	return u.String(), nil
}

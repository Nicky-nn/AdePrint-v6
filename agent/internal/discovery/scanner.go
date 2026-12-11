package discovery

import (
	"context"
	"fmt"
	"net"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/adeprint/adeprint/agent/internal/printer"
)

// DetectedPrinter represents an ESC/POS printer discovered on USB, LAN (:9100), or OS raw queue.
type DetectedPrinter struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	DriverType     string `json:"driver_type"` // escpos_tcp | escpos_usb | os_raw
	Target         string `json:"target"`      // 192.168.1.50:9100 | /dev/usb/lp0 | \\?\usb#... | QueueName
	Transport      string `json:"transport"`   // network | usb_raw | usb_serial | os_queue
	Status         string `json:"status"`      // online | no_paper | cover_open | detected
	Detail         string `json:"detail,omitempty"`
	Driverless     bool   `json:"driverless"`
	SuggestedAlias string `json:"suggested_alias"`
}

// Scanner discovers local USB/OS printers and LAN TCP :9100 ESC/POS printers.
type Scanner struct {
	mu       sync.RWMutex
	last     []DetectedPrinter
	lastAt   time.Time
	scanning bool
}

func NewScanner() *Scanner {
	return &Scanner{}
}

// Snapshot returns the latest cached scan results and timestamp.
func (s *Scanner) Snapshot() ([]DetectedPrinter, time.Time, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]DetectedPrinter, len(s.last))
	copy(out, s.last)
	return out, s.lastAt, s.scanning
}

// StartBackground runs an initial scan and refreshes periodically.
func (s *Scanner) StartBackground(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 60 * time.Second
	}
	_, _ = s.Scan(ctx)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			scanCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			_, _ = s.Scan(scanCtx)
			cancel()
		}
	}
}

// Scan detects USB (driverless), OS raw queues, and LAN :9100 ESC/POS printers concurrently.
func (s *Scanner) Scan(ctx context.Context) ([]DetectedPrinter, error) {
	s.mu.Lock()
	if s.scanning {
		cached := make([]DetectedPrinter, len(s.last))
		copy(cached, s.last)
		s.mu.Unlock()
		return cached, nil
	}
	s.scanning = true
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.scanning = false
		s.mu.Unlock()
	}()

	var wg sync.WaitGroup
	var mu sync.Mutex
	var found []DetectedPrinter

	appendFound := func(items []DetectedPrinter) {
		if len(items) == 0 {
			return
		}
		mu.Lock()
		found = append(found, items...)
		mu.Unlock()
	}

	wg.Add(2)
	go func() {
		defer wg.Done()
		appendFound(detectLocalPrinters(ctx))
	}()
	go func() {
		defer wg.Done()
		appendFound(scanLANPort9100(ctx, localSubnets(), 9100, 350*time.Millisecond))
	}()
	wg.Wait()

	// Deduplicate by driver_type + target
	seen := make(map[string]struct{}, len(found))
	dedup := make([]DetectedPrinter, 0, len(found))
	for _, p := range found {
		key := p.DriverType + "|" + p.Target
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		if p.ID == "" {
			p.ID = sanitizeAlias(p.DriverType + "_" + p.Target)
		}
		if p.SuggestedAlias == "" {
			p.SuggestedAlias = sanitizeAlias(p.Name)
		}
		dedup = append(dedup, p)
	}

	sort.Slice(dedup, func(i, j int) bool {
		if dedup[i].Transport != dedup[j].Transport {
			return transportRank(dedup[i].Transport) < transportRank(dedup[j].Transport)
		}
		return dedup[i].Target < dedup[j].Target
	})

	s.mu.Lock()
	s.last = dedup
	s.lastAt = time.Now()
	s.mu.Unlock()

	return dedup, nil
}

func transportRank(t string) int {
	switch t {
	case "usb_raw":
		return 0
	case "network":
		return 1
	case "usb_serial":
		return 2
	case "os_queue":
		return 3
	default:
		return 4
	}
}

// scanLANPort9100 sweeps candidate IPv4 /24 prefixes for open raw ESC/POS TCP ports.
func scanLANPort9100(ctx context.Context, prefixes []string, port int, dialTimeout time.Duration) []DetectedPrinter {
	if len(prefixes) == 0 {
		return nil
	}
	if port <= 0 {
		port = 9100
	}
	if dialTimeout <= 0 {
		dialTimeout = 350 * time.Millisecond
	}

	var hosts []string
	for _, prefix := range prefixes {
		for last := 1; last <= 254; last++ {
			hosts = append(hosts, fmt.Sprintf("%s.%d", prefix, last))
		}
	}

	jobs := make(chan string, len(hosts))
	for _, h := range hosts {
		jobs <- h
	}
	close(jobs)

	const workers = 64
	var wg sync.WaitGroup
	var mu sync.Mutex
	var results []DetectedPrinter

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			dialer := net.Dialer{Timeout: dialTimeout}
			for ip := range jobs {
				if ctx.Err() != nil {
					return
				}
				target := fmt.Sprintf("%s:%d", ip, port)
				conn, err := dialer.DialContext(ctx, "tcp", target)
				if err != nil {
					continue
				}
				_ = conn.Close()

				// Probe physical ESC/POS state via DLE EOT
				probeCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
				st, detail := printer.ProbeESCPOSStatus(probeCtx, target)
				cancel()
				if st == "" {
					st = "online"
				}

				parts := strings.Split(ip, ".")
				lastOctet := ip
				if len(parts) == 4 {
					lastOctet = parts[3]
				}
				item := DetectedPrinter{
					ID:             "net_" + strings.ReplaceAll(ip, ".", "_"),
					Name:           fmt.Sprintf("Impresora Red (%s)", ip),
					DriverType:     "escpos_tcp",
					Target:         target,
					Transport:      "network",
					Status:         st,
					Detail:         detail,
					Driverless:     true,
					SuggestedAlias: "red_" + lastOctet,
				}
				mu.Lock()
				results = append(results, item)
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return results
}

func localSubnets() []string {
	seen := make(map[string]struct{})
	var prefixes []string

	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		// Skip common virtual/docker/VPN interfaces to keep LAN scan fast and relevant
		lower := strings.ToLower(iface.Name)
		if strings.HasPrefix(lower, "docker") || strings.HasPrefix(lower, "br-") ||
			strings.HasPrefix(lower, "veth") || strings.HasPrefix(lower, "utun") ||
			strings.HasPrefix(lower, "awdl") || strings.HasPrefix(lower, "llw") ||
			strings.HasPrefix(lower, "tailscale") || strings.HasPrefix(lower, "wg") {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			// Only scan private LAN ranges (10.x, 172.16-31.x, 192.168.x)
			if !isPrivateIPv4(ip4) {
				continue
			}
			prefix := fmt.Sprintf("%d.%d.%d", ip4[0], ip4[1], ip4[2])
			if _, exists := seen[prefix]; !exists {
				seen[prefix] = struct{}{}
				prefixes = append(prefixes, prefix)
			}
		}
	}
	return prefixes
}

func isPrivateIPv4(ip net.IP) bool {
	if ip[0] == 10 {
		return true
	}
	if ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31 {
		return true
	}
	if ip[0] == 192 && ip[1] == 168 {
		return true
	}
	return false
}

// GetLocalLANIP returns the host's primary non-loopback IPv4 address for LAN clients.
func GetLocalLANIP() string {
	if conn, err := net.DialTimeout("udp4", "8.8.8.8:80", 300*time.Millisecond); err == nil {
		defer conn.Close()
		if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok && addr.IP != nil && !addr.IP.IsLoopback() {
			if ip4 := addr.IP.To4(); ip4 != nil {
				return ip4.String()
			}
		}
	}
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipNet, ok := a.(*net.IPNet); ok {
				if ip4 := ipNet.IP.To4(); ip4 != nil && !ip4.IsLoopback() {
					return ip4.String()
				}
			}
		}
	}
	return ""
}

var aliasRe = regexp.MustCompile(`[^a-z0-9_]+`)

func sanitizeAlias(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, "-", "_")
	s = strings.ReplaceAll(s, " ", "_")
	s = aliasRe.ReplaceAllString(s, "_")
	s = strings.Trim(s, "_")
	if len(s) > 28 {
		s = s[:28]
	}
	if s == "" {
		return "impresora"
	}
	return s
}

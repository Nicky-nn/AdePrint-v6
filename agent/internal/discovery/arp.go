package discovery

import (
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
)

var macPattern = regexp.MustCompile(`(?i)\b([0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2}\b`)

// LookupMAC resolves a LAN IPv4 address to its hardware MAC address using the OS ARP cache.
// For loopback requests (127.0.0.1 / ::1), it returns the host machine's own primary NIC MAC.
// Returns "" if the IP is remote/routed or not present in the local ARP table.
func LookupMAC(ipStr string) string {
	ipStr = strings.TrimSpace(ipStr)
	if ipStr == "" {
		return ""
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return ""
	}
	if ip.IsLoopback() {
		return hostPrimaryMAC()
	}
	// Only private LAN IPs can exist in the local ARP table
	if !ip.IsPrivate() && !ip.IsLinkLocalUnicast() {
		return ""
	}

	switch runtime.GOOS {
	case "linux":
		if mac := lookupMACLinuxProc(ipStr); mac != "" {
			return mac
		}
		return lookupMACCommand("arp", "-n", ipStr)
	case "darwin":
		return lookupMACCommand("arp", "-n", ipStr)
	case "windows":
		return lookupMACCommand("arp", "-a", ipStr)
	default:
		return ""
	}
}

func lookupMACLinuxProc(targetIP string) string {
	data, err := os.ReadFile("/proc/net/arp")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 4 && fields[0] == targetIP {
			return normalizeMAC(fields[3])
		}
	}
	return ""
}

func lookupMACCommand(bin string, args ...string) string {
	out, err := exec.Command(bin, args...).Output()
	if err != nil {
		return ""
	}
	raw := macPattern.FindString(string(out))
	return normalizeMAC(raw)
}

func hostPrimaryMAC() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagUp == 0 {
			continue
		}
		if len(iface.HardwareAddr) == 6 {
			return normalizeMAC(iface.HardwareAddr.String())
		}
	}
	return ""
}

func normalizeMAC(raw string) string {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "-", ":"))
	if raw == "" {
		return ""
	}
	parts := strings.Split(raw, ":")
	if len(parts) != 6 {
		return ""
	}
	allZero := true
	allFF := true
	for i, p := range parts {
		if len(p) == 1 {
			p = "0" + p
		}
		p = strings.ToUpper(p)
		if p != "00" {
			allZero = false
		}
		if p != "FF" {
			allFF = false
		}
		parts[i] = p
	}
	if allZero || allFF {
		return ""
	}
	return strings.Join(parts, ":")
}

package license

import (
	"crypto/sha256"
	"encoding/hex"
	"net"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

// GetMachineID computes a deterministic, hardware-bound identifier for this host.
// It uses OS-native machine UUIDs without CGO and falls back to hostname + MAC.
func GetMachineID() string {
	raw := readNativeMachineUUID()
	if raw == "" {
		raw = fallbackMachineFingerprint()
	}
	sum := sha256.Sum256([]byte("adeprint-machine-v1:" + strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:16]) // 32 hex chars
}

func readNativeMachineUUID() string {
	switch runtime.GOOS {
	case "darwin":
		out, err := exec.Command("ioreg", "-rd1", "-c", "IOPlatformExpertDevice").Output()
		if err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				if strings.Contains(line, "IOPlatformUUID") {
					parts := strings.Split(line, "=")
					if len(parts) == 2 {
						id := strings.Trim(strings.TrimSpace(parts[1]), `"`)
						if id != "" {
							return id
						}
					}
				}
			}
		}
	case "windows":
		out, err := exec.Command("reg", "query", `HKLM\SOFTWARE\Microsoft\Cryptography`, "/v", "MachineGuid").Output()
		if err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				if strings.Contains(line, "MachineGuid") {
					fields := strings.Fields(line)
					if len(fields) >= 3 {
						return fields[len(fields)-1]
					}
				}
			}
		}
	case "linux":
		for _, p := range []string{"/etc/machine-id", "/var/lib/dbus/machine-id", "/sys/class/dmi/id/product_uuid"} {
			if b, err := os.ReadFile(p); err == nil {
				s := strings.TrimSpace(string(b))
				if s != "" {
					return s
				}
			}
		}
	}
	return ""
}

func fallbackMachineFingerprint() string {
	host, _ := os.Hostname()
	var macs []string
	ifaces, err := net.Interfaces()
	if err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagLoopback != 0 || len(iface.HardwareAddr) == 0 {
				continue
			}
			macs = append(macs, iface.HardwareAddr.String())
		}
	}
	return host + "|" + strings.Join(macs, ",")
}

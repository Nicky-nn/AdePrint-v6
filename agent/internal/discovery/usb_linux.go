//go:build linux

package discovery

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func detectLocalPrinters(ctx context.Context) []DetectedPrinter {
	var found []DetectedPrinter

	// 1. Driverless USB printers via Linux kernel usblp (/dev/usb/lp*)
	lpPaths, _ := filepath.Glob("/dev/usb/lp*")
	for _, devPath := range lpPaths {
		base := filepath.Base(devPath)
		name := readLinuxUSBLPName(base)
		if name == "" {
			name = fmt.Sprintf("Impresora USB (%s)", base)
		}
		found = append(found, DetectedPrinter{
			ID:             "usb_" + base,
			Name:           name,
			DriverType:     "escpos_usb",
			Target:         devPath,
			Transport:      "usb_raw",
			Status:         "online",
			Detail:         "USB directo sin driver (usblp)",
			Driverless:     true,
			SuggestedAlias: sanitizeAlias("usb_" + base),
		})
	}

	// 2. USB serial adapters commonly used by thermal printers (/dev/ttyUSB*, /dev/ttyACM*)
	for _, pattern := range []string{"/dev/ttyUSB*", "/dev/ttyACM*"} {
		serialPaths, _ := filepath.Glob(pattern)
		for _, devPath := range serialPaths {
			base := filepath.Base(devPath)
			found = append(found, DetectedPrinter{
				ID:             "serial_" + base,
				Name:           fmt.Sprintf("Puerto Serial USB (%s)", base),
				DriverType:     "escpos_usb",
				Target:         devPath,
				Transport:      "usb_serial",
				Status:         "detected",
				Detail:         "Puerto serial USB",
				Driverless:     true,
				SuggestedAlias: sanitizeAlias(base),
			})
		}
	}

	// 3. Optional OS CUPS queues (sent via `lp -o raw`)
	out, err := exec.CommandContext(ctx, "lpstat", "-p").Output()
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			fields := strings.Fields(line)
			if len(fields) >= 2 && (fields[0] == "printer" || fields[0] == "impresora") {
				qName := fields[1]
				found = append(found, DetectedPrinter{
					ID:             "cups_" + sanitizeAlias(qName),
					Name:           qName + " (CUPS Raw)",
					DriverType:     "os_raw",
					Target:         qName,
					Transport:      "os_queue",
					Status:         "detected",
					Detail:         "Cola del sistema (modo raw)",
					Driverless:     false,
					SuggestedAlias: sanitizeAlias(qName),
				})
			}
		}
	}

	return found
}

func readLinuxUSBLPName(lpBase string) string {
	// /sys/class/usbmisc/lp0/device/ieee1284_id often contains MFG:...;MDL:...;
	idBytes, err := os.ReadFile(filepath.Join("/sys/class/usbmisc", lpBase, "device", "ieee1284_id"))
	if err == nil {
		var mfg, mdl string
		for _, part := range strings.Split(string(idBytes), ";") {
			kv := strings.SplitN(part, ":", 2)
			if len(kv) != 2 {
				continue
			}
			k := strings.ToUpper(strings.TrimSpace(kv[0]))
			v := strings.TrimSpace(kv[1])
			switch k {
			case "MFG", "MANUFACTURER":
				mfg = v
			case "MDL", "MODEL":
				mdl = v
			}
		}
		if mdl != "" {
			if mfg != "" && !strings.Contains(strings.ToLower(mdl), strings.ToLower(mfg)) {
				return mfg + " " + mdl
			}
			return mdl
		}
	}
	return ""
}

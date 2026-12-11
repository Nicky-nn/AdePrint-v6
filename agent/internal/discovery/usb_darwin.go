//go:build darwin

package discovery

import (
	"context"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
)

const macOSUSBBackend = "/usr/libexec/cups/backend/usb"

func detectLocalPrinters(ctx context.Context) []DetectedPrinter {
	var found []DetectedPrinter

	// 1. Driverless USB Printer Class (0x07) devices via macOS built-in IOKit USB backend.
	// Works with zero manufacturer drivers and zero CUPS queues installed.
	if out, err := exec.CommandContext(ctx, macOSUSBBackend).Output(); err == nil {
		for idx, line := range strings.Split(string(out), "\n") {
			uri, name, ok := parseCUPSUSBLine(line)
			if !ok {
				continue
			}
			if name == "" {
				name = fmt.Sprintf("Impresora USB #%d", idx+1)
			}
			found = append(found, DetectedPrinter{
				ID:             "usb_" + sanitizeAlias(name),
				Name:           name,
				DriverType:     "escpos_usb",
				Target:         uri,
				Transport:      "usb_raw",
				Status:         "online",
				Detail:         "USB directo sin driver",
				Driverless:     true,
				SuggestedAlias: sanitizeAlias(name),
			})
		}
	}

	// 2. USB serial devices commonly exposed by some thermal printers (/dev/cu.usb*)
	for _, pattern := range []string{"/dev/cu.usbserial*", "/dev/cu.usbmodem*"} {
		matches, _ := filepath.Glob(pattern)
		for _, devPath := range matches {
			base := filepath.Base(devPath)
			found = append(found, DetectedPrinter{
				ID:             "usbserial_" + sanitizeAlias(base),
				Name:           fmt.Sprintf("Impresora USB Serial (%s)", base),
				DriverType:     "escpos_usb",
				Target:         devPath,
				Transport:      "usb_raw",
				Status:         "online",
				Detail:         "Puerto USB serial sin driver",
				Driverless:     true,
				SuggestedAlias: sanitizeAlias(base),
			})
		}
	}

	// 3. Optional installed macOS CUPS queues (printed via `lp -o raw`)
	if out, err := exec.CommandContext(ctx, "lpstat", "-p").Output(); err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			fields := strings.Fields(line)
			if len(fields) >= 2 && (fields[0] == "printer" || fields[0] == "impresora") {
				qName := fields[1]
				found = append(found, DetectedPrinter{
					ID:             "cups_" + sanitizeAlias(qName),
					Name:           qName + " (macOS Raw)",
					DriverType:     "os_raw",
					Target:         qName,
					Transport:      "os_queue",
					Status:         "online",
					Detail:         "Cola macOS (modo raw)",
					Driverless:     false,
					SuggestedAlias: sanitizeAlias(qName),
				})
			}
		}
	}

	return found
}

// parseCUPSUSBLine parses lines like:
// direct usb://Printer/POS-80C?serial=012345678AB "Printer POS-80C" "Printer POS-80C" "..." ""
func parseCUPSUSBLine(line string) (uri, name string, ok bool) {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "direct usb://") {
		return "", "", false
	}
	rest := strings.TrimPrefix(line, "direct ")
	spaceIdx := strings.IndexByte(rest, ' ')
	if spaceIdx <= 0 {
		return rest, "", true
	}
	uri = rest[:spaceIdx]
	afterURI := strings.TrimSpace(rest[spaceIdx+1:])
	if strings.HasPrefix(afterURI, "\"") {
		if endQuote := strings.IndexByte(afterURI[1:], '"'); endQuote >= 0 {
			name = afterURI[1 : 1+endQuote]
		}
	}
	return uri, name, true
}

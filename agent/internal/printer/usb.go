package printer

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

// PrintRawUSB writes raw ESC/POS bytes to a USB device node (/dev/usb/lp0, \\.\USB001, \\?\usb#...)
// or sends raw bytes via macOS/Linux USB backend (usb://...) or OS raw queue.
func PrintRawUSB(ctx context.Context, target string, job PrintJob, paperWidthMM int, autoCut bool) error {
	target = strings.TrimSpace(target)
	if target == "" {
		return fmt.Errorf("empty USB printer target")
	}

	data, err := BuildSmartESCPOSPayload(ctx, job, paperWidthMM, autoCut)
	if err != nil {
		return err
	}

	// Direct device path:
	// - Linux: /dev/usb/lp0, /dev/ttyUSB0, /dev/ttyACM0
	// - macOS: /dev/cu.usbserial*, /dev/cu.usbmodem*
	// - Windows: \\?\usb#vid_... (USBPRINT sin driver), \\.\USB001, \\.\COM3
	if strings.HasPrefix(target, "/dev/") || strings.HasPrefix(target, `\\.\`) || strings.HasPrefix(target, `\\?\`) {
		f, err := os.OpenFile(target, os.O_WRONLY, 0)
		if err != nil {
			return fmt.Errorf("open usb device %s: %w", target, err)
		}
		defer f.Close()
		if _, err := f.Write(data); err != nil {
			return fmt.Errorf("write usb device %s: %w", target, err)
		}
		return nil
	}

	// Fallback: OS raw queue (CUPS raw mode on macOS/Linux, or Windows PowerShell raw/copy).
	tmp, err := os.CreateTemp("", "adeprint-raw-*.bin")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	_ = tmp.Close()

	// Direct driverless USB URI (usb://...) via OS native USB printer backend (macOS / Linux)
	if strings.HasPrefix(target, "usb://") {
		backend := "/usr/libexec/cups/backend/usb"
		if runtime.GOOS == "linux" {
			backend = "/usr/lib/cups/backend/usb"
		}
		cmd := exec.CommandContext(ctx, backend, "1", "adeprint", "AdePrint", "1", "", tmpPath)
		cmd.Env = append(os.Environ(), "DEVICE_URI="+target)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("usb backend print failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}
		return nil
	}

	switch runtime.GOOS {
	case "darwin", "linux":
		cmd := exec.CommandContext(ctx, "lp", "-d", target, "-o", "raw", tmpPath)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("lp raw failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}
		return nil
	case "windows":
		// Supports shared printer UNC paths like \\localhost\ThermalPrinter
		cmd := exec.CommandContext(ctx, "cmd", "/C", "copy", "/B", tmpPath, target)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("windows raw usb copy failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}
		return nil
	default:
		return fmt.Errorf("raw USB printing not supported on %s for target %q", runtime.GOOS, target)
	}
}

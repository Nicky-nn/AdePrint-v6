package printer

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"
)

var (
	dleEOTStatus  = []byte{0x10, 0x04, 0x01} // Printer status
	dleEOTOffline = []byte{0x10, 0x04, 0x02} // Offline cause (cover open / error)
	dleEOTPaper   = []byte{0x10, 0x04, 0x04} // Paper roll sensor status
)

// NormalizeTCPTarget ensures host:9100 format when port is omitted.
func NormalizeTCPTarget(target string) string {
	target = strings.TrimSpace(target)
	if target == "" {
		return ""
	}
	if _, _, err := net.SplitHostPort(target); err == nil {
		return target
	}
	return net.JoinHostPort(target, "9100")
}

// ProbeESCPOSStatus connects to a raw ESC/POS printer on TCP (default 9100) and
// queries physical state via DLE EOT (0x10 0x04 0x01 and 0x10 0x04 0x04, plus 0x02).
func ProbeESCPOSStatus(ctx context.Context, target string) (status string, detail string) {
	addr := NormalizeTCPTarget(target)
	if addr == "" {
		return "offline", "empty printer address"
	}

	dialer := net.Dialer{Timeout: 2 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return "offline", err.Error()
	}
	defer conn.Close()

	return queryDLEEOT(conn)
}

func queryDLEEOT(conn net.Conn) (status string, detail string) {
	readByte := func(cmd []byte) (byte, bool) {
		_ = conn.SetWriteDeadline(time.Now().Add(800 * time.Millisecond))
		if _, err := conn.Write(cmd); err != nil {
			return 0, false
		}
		_ = conn.SetReadDeadline(time.Now().Add(350 * time.Millisecond))
		var buf [1]byte
		n, err := conn.Read(buf[:])
		if err != nil || n == 0 {
			return 0, false
		}
		return buf[0], true
	}

	if b1, ok := readByte(dleEOTStatus); ok {
		if b1&0x08 != 0 {
			// Bit 3 set means offline; inspect offline cause (0x10 0x04 0x02) too.
			if b2, ok2 := readByte(dleEOTOffline); ok2 && b2&0x04 != 0 {
				return "cover_open", "printer cover open (DLE EOT 02)"
			}
			// Also check paper sensor before declaring generic offline.
			if b4, ok4 := readByte(dleEOTPaper); ok4 && b4&0x60 == 0x60 {
				return "no_paper", "paper roll end detected (DLE EOT 04)"
			}
			return "offline", fmt.Sprintf("printer offline (status=0x%02x)", b1)
		}
	}

	if b4, ok4 := readByte(dleEOTPaper); ok4 {
		if b4&0x60 == 0x60 {
			return "no_paper", "paper roll end detected (DLE EOT 04)"
		}
		if b4&0x0C == 0x0C {
			return "online", "paper near end warning"
		}
	}

	return "online", "ready"
}

// PrintESCPOSOverTCP checks physical printer readiness via DLE EOT and writes the ESC/POS bytes to port 9100.
func PrintESCPOSOverTCP(ctx context.Context, target string, job PrintJob, paperWidthMM int, autoCut bool) (PrinterHealth, error) {
	addr := NormalizeTCPTarget(target)
	if addr == "" {
		return PrinterHealth{Status: "offline", Detail: "missing TCP target"}, errors.New("missing ESC/POS TCP target")
	}

	payload, err := BuildSmartESCPOSPayload(ctx, job, paperWidthMM, autoCut)
	if err != nil {
		return PrinterHealth{Status: "error", Detail: err.Error()}, err
	}

	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return PrinterHealth{Status: "offline", Detail: err.Error()}, fmt.Errorf("connect escpos %s: %w", addr, err)
	}
	defer conn.Close()

	st, detail := queryDLEEOT(conn)
	if st == "cover_open" || st == "no_paper" || st == "offline" {
		return PrinterHealth{Status: st, Detail: detail}, fmt.Errorf("printer %s unavailable: %s", addr, detail)
	}

	_ = conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	if _, err := conn.Write(payload); err != nil {
		return PrinterHealth{Status: "error", Detail: err.Error()}, fmt.Errorf("write escpos %s: %w", addr, err)
	}

	return PrinterHealth{Status: "online", Detail: detail}, nil
}

// BuildESCPOSPayload is a compatibility helper that delegates to BuildSmartESCPOSPayload with 80mm default.
func BuildESCPOSPayload(job PrintJob) ([]byte, error) {
	return BuildSmartESCPOSPayload(context.Background(), job, 80, true)
}

package printer

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/adeprint/adeprint/agent/internal/store"
)

// startMockESCPOSPrinter simulates a thermal printer on TCP port (with DLE EOT responses).
func startMockESCPOSPrinter(t *testing.T, statusByte, offlineByte, paperByte byte) (addr string, received *bytes.Buffer, mu *sync.Mutex, closeFn func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock printer: %v", err)
	}
	var buf bytes.Buffer
	var lock sync.Mutex
	done := make(chan struct{})

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				select {
				case <-done:
					return
				default:
					return
				}
			}
			go func(c net.Conn) {
				defer c.Close()
				tmp := make([]byte, 1024)
				for {
					n, err := c.Read(tmp)
					if n > 0 {
						chunk := tmp[:n]
						// Handle DLE EOT queries
						if len(chunk) >= 3 && chunk[0] == 0x10 && chunk[1] == 0x04 {
							switch chunk[2] {
							case 0x01:
								_, _ = c.Write([]byte{statusByte})
							case 0x02:
								_, _ = c.Write([]byte{offlineByte})
							case 0x04:
								_, _ = c.Write([]byte{paperByte})
							}
							if len(chunk) > 3 {
								lock.Lock()
								buf.Write(chunk[3:])
								lock.Unlock()
							}
						} else {
							lock.Lock()
							buf.Write(chunk)
							lock.Unlock()
						}
					}
					if err != nil {
						if !errors.Is(err, io.EOF) {
							return
						}
						return
					}
				}
			}(conn)
		}
	}()

	return ln.Addr().String(), &buf, &lock, func() {
		close(done)
		_ = ln.Close()
	}
}

func TestEngineDeduplicationExpirationAndESCPOS(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/config.json")
	if err != nil {
		t.Fatalf("open agent config: %v", err)
	}
	defer st.Close()

	addr, buf, mu, stopPrinter := startMockESCPOSPrinter(t, 0x12, 0x12, 0x12) // all OK
	defer stopPrinter()

	ctx := context.Background()
	if err := st.UpsertPrinterMapping(ctx, store.PrinterMapping{
		Alias:      "caja_1",
		DriverType: "escpos_tcp",
		Target:     addr,
		PaperWidth: 80,
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertPrinterMapping: %v", err)
	}

	eng := NewEngine(st, nil, nil)
	defer eng.Close()

	// 1. Valid print job
	res := eng.Submit(ctx, PrintJob{
		JobID:        "ord-001",
		PrinterAlias: "caja_1",
		Format:       "escpos_text",
		Payload:      "Ticket #001",
		Cut:          BoolPtr(true),
		ExpiresAt:    time.Now().Add(2 * time.Minute).Unix(),
	})
	if res.Status != "printed" {
		t.Fatalf("expected printed, got %+v", res)
	}

	var printedStr string
	deadline := time.Now().Add(500 * time.Millisecond)
	for time.Now().Before(deadline) {
		mu.Lock()
		printedStr = buf.String()
		mu.Unlock()
		if bytes.Contains([]byte(printedStr), []byte("Ticket #001")) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !bytes.Contains([]byte(printedStr), []byte("Ticket #001")) {
		t.Fatalf("expected payload on wire, got %q", printedStr)
	}

	// 2. Duplicate job_id -> already_printed
	dup := eng.Submit(ctx, PrintJob{
		JobID:        "ord-001",
		PrinterAlias: "caja_1",
		Format:       "escpos_text",
		Payload:      "Ticket #001",
	})
	if dup.Status != "already_printed" {
		t.Fatalf("expected already_printed, got %+v", dup)
	}

	// 3. Zombie job (expired) -> expired
	exp := eng.Submit(ctx, PrintJob{
		JobID:        "ord-zombie",
		PrinterAlias: "caja_1",
		Format:       "escpos_text",
		Payload:      "Old Ticket",
		ExpiresAt:    time.Now().Add(-10 * time.Second).Unix(),
	})
	if exp.Status != "expired" {
		t.Fatalf("expected expired, got %+v", exp)
	}
}

func TestESCPOSPaperOutDetection(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/config.json")
	if err != nil {
		t.Fatalf("open agent config: %v", err)
	}
	defer st.Close()

	// DLE EOT 04 returns 0x60 -> paper end
	addr, _, _, stopPrinter := startMockESCPOSPrinter(t, 0x12, 0x12, 0x60)
	defer stopPrinter()

	ctx := context.Background()
	_ = st.UpsertPrinterMapping(ctx, store.PrinterMapping{
		Alias:      "mostrador",
		DriverType: "escpos_tcp",
		Target:     addr,
		Enabled:    true,
	})

	eng := NewEngine(st, nil, nil)
	defer eng.Close()

	res := eng.Submit(ctx, PrintJob{
		JobID:        "ord-nopaper",
		PrinterAlias: "mostrador",
		Format:       "escpos_text",
		Payload:      "Ticket #002",
	})
	if res.Status != "error" {
		t.Fatalf("expected error on paper out, got %+v", res)
	}

	m, ok, _ := st.GetPrinterMapping(ctx, "mostrador")
	if !ok || m.LastStatus != "no_paper" {
		t.Fatalf("expected printer health no_paper, got %+v", m)
	}
}

func TestBuildTestTicketESCPOSWithLogoAndCut(t *testing.T) {
	raw := BuildTestTicketESCPOS("Impresora 1", "escpos_tcp", "192.168.1.50:9100", "online", 58, true)

	// Must start with ESC @
	if !bytes.HasPrefix(raw, []byte{0x1B, 0x40}) {
		t.Fatalf("expected ESC @ init prefix")
	}
	// Must contain GS v 0 raster graphics header for embedded logo
	if !bytes.Contains(raw, []byte{0x1D, 0x76, 0x30, 0x00}) {
		t.Fatalf("expected GS v 0 logo raster bytes in test print")
	}
	// Must contain version, paper width and status text
	if !bytes.Contains(raw, []byte("ADEPRINT v6.0")) || !bytes.Contains(raw, []byte("Papel     : 58 mm")) || !bytes.Contains(raw, []byte("Estado    : online")) {
		t.Fatalf("expected ADEPRINT v6.0, 58 mm, and status in test print")
	}
	// Must end with GS V B 0 paper cut
	if !bytes.HasSuffix(raw, []byte{0x1D, 0x56, 0x42, 0x00}) {
		t.Fatalf("expected GS V B 0 paper cut suffix")
	}
}

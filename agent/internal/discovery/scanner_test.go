package discovery

import (
	"context"
	"net"
	"strconv"
	"testing"
	"time"
)

func TestSanitizeAlias(t *testing.T) {
	cases := map[string]string{
		"Caja Principal":    "caja_principal",
		"EPSON TM-T20III":   "epson_tm_t20iii",
		"192.168.1.50:9100": "192_168_1_50_9100",
		"   ":               "impresora",
	}
	for in, want := range cases {
		if got := sanitizeAlias(in); got != want {
			t.Fatalf("sanitizeAlias(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestScanLANPort9100FindsMockPrinter(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 64)
				for {
					n, err := c.Read(buf)
					if n >= 3 && buf[0] == 0x10 && buf[1] == 0x04 {
						_, _ = c.Write([]byte{0x12}) // online, paper OK
					}
					if err != nil {
						return
					}
				}
			}(conn)
		}
	}()

	_, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	// Scan loopback /24 prefix (127.0.0.1 will match)
	found := scanLANPort9100(ctx, []string{"127.0.0"}, port, 150*time.Millisecond)
	if len(found) == 0 {
		t.Fatalf("expected mock ESC/POS printer on 127.0.0.1:%d to be detected", port)
	}
	if found[0].DriverType != "escpos_tcp" || found[0].Status != "online" {
		t.Fatalf("unexpected detected printer: %+v", found[0])
	}
}

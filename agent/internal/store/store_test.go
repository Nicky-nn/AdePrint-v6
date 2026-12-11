package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestStoreJSONPersistenceAndDedupe(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	s, err := Open(cfgPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	ctx := context.Background()
	if err := s.SetState(ctx, "relay_url", "https://print.example.com"); err != nil {
		t.Fatalf("SetState: %v", err)
	}
	if err := s.UpsertPrinterMapping(ctx, PrinterMapping{
		Alias:      "caja_1",
		DriverType: "escpos_tcp",
		Target:     "192.168.1.50:9100",
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertPrinterMapping: %v", err)
	}
	if err := s.AddStation(ctx, Station{
		ID:         "st_1",
		Name:       "Caja 1",
		DeviceType: "pc",
	}); err != nil {
		t.Fatalf("AddStation: %v", err)
	}

	// Re-open from disk and verify persistence
	s2, err := Open(cfgPath)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	if u, ok, _ := s2.GetState(ctx, "relay_url"); !ok || u != "https://print.example.com" {
		t.Fatalf("unexpected relay_url: %q (%v)", u, ok)
	}
	if m, ok, _ := s2.GetPrinterMapping(ctx, "caja_1"); !ok || m.Target != "192.168.1.50:9100" {
		t.Fatalf("unexpected printer: %+v (%v)", m, ok)
	}
	if sts, _ := s2.ListStations(ctx); len(sts) != 1 || sts[0].Name != "Caja 1" {
		t.Fatalf("unexpected stations: %+v", sts)
	}

	// In-memory job deduplication
	rec := PrintJobRecord{JobID: "job-100", PrinterAlias: "caja_1", Source: "lan", Status: "queued"}
	if err := s2.ReserveJob(ctx, rec); err != nil {
		t.Fatalf("ReserveJob first: %v", err)
	}
	if err := s2.MarkJobResult(ctx, "job-100", "printed", ""); err != nil {
		t.Fatalf("MarkJobResult: %v", err)
	}
	if err := s2.ReserveJob(ctx, rec); !errors.Is(err, ErrDuplicateJob) {
		t.Fatalf("expected ErrDuplicateJob, got %v", err)
	}
}

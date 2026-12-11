package printer

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"testing"
)

func minimalTestPDFBytes() []byte {
	text := "BT /F1 18 Tf 40 700 Td (AdePrint PDF Test) Tj ET"
	obj1 := "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
	obj2 := "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
	obj3 := "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n"
	obj4 := "4 0 obj << /Length 49 >> stream\n" + text + "\nendstream endobj\n"
	obj5 := "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n"
	return []byte("%PDF-1.4\n" + obj1 + obj2 + obj3 + obj4 + obj5 + "trailer << /Root 1 0 R >>\n%%EOF\n")
}

func TestSmartAutoDetectImageBase64AndDataURI(t *testing.T) {
	b64 := base64.StdEncoding.EncodeToString(embeddedLogoPNG)

	// 1. Raw base64 PNG with NO format field -> auto-detected!
	raw, err := BuildSmartESCPOSPayload(context.Background(), PrintJob{
		Payload: b64,
	}, 80, true)
	if err != nil {
		t.Fatalf("auto PNG base64 failed: %v", err)
	}
	if !bytes.Contains(raw, []byte{0x1D, 0x76, 0x30, 0x00}) {
		t.Fatalf("expected GS v 0 raster command for PNG")
	}
	if !bytes.HasSuffix(raw, []byte{0x1D, 0x56, 0x42, 0x00}) {
		t.Fatalf("expected GS V B 0 cut command")
	}

	// 2. Data URI PNG -> auto-detected!
	raw2, err := BuildSmartESCPOSPayload(context.Background(), PrintJob{
		Payload: "data:image/png;base64," + b64,
		Cut:     BoolPtr(false),
	}, 58, true)
	if err != nil {
		t.Fatalf("data URI PNG failed: %v", err)
	}
	if !bytes.Contains(raw2, []byte{0x1D, 0x76, 0x30, 0x00}) {
		t.Fatalf("expected GS v 0 raster command for data URI PNG")
	}
	if bytes.HasSuffix(raw2, []byte{0x1D, 0x56, 0x42, 0x00}) {
		t.Fatalf("expected NO cut when cut=false")
	}
}

func TestSmartAutoDetectPDFAndURL(t *testing.T) {
	pdfBytes := minimalTestPDFBytes()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/doc.pdf":
			w.Header().Set("Content-Type", "application/pdf")
			_, _ = w.Write(pdfBytes)
		case "/logo.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(embeddedLogoPNG)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	// 1. Auto-detect PDF URL (just passing url, no format!)
	pdfOut, err := BuildSmartESCPOSPayload(context.Background(), PrintJob{
		URL: srv.URL + "/doc.pdf",
	}, 80, true)
	if err != nil {
		t.Fatalf("PDF URL failed: %v", err)
	}
	if !bytes.Contains(pdfOut, []byte{0x1D, 0x76, 0x30, 0x00}) {
		t.Fatalf("expected GS v 0 raster command for PDF URL")
	}
	if !bytes.HasSuffix(pdfOut, []byte{0x1D, 0x56, 0x42, 0x00}) {
		t.Fatalf("expected paper cut for PDF URL")
	}

	// 2. Auto-detect Image URL put directly in payload
	imgOut, err := BuildSmartESCPOSPayload(context.Background(), PrintJob{
		Payload: srv.URL + "/logo.png",
	}, 58, true)
	if err != nil {
		t.Fatalf("Image URL in payload failed: %v", err)
	}
	if !bytes.Contains(imgOut, []byte{0x1D, 0x76, 0x30, 0x00}) {
		t.Fatalf("expected GS v 0 raster command for Image URL")
	}
}

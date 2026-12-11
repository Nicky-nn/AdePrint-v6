package printer

import (
	"bytes"
	_ "embed"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/png"
	"runtime"
	"strings"
	"time"
)

//go:embed logo.png
var embeddedLogoPNG []byte

// BuildTestTicketESCPOS builds a complete ESC/POS binary test receipt including:
// - Embedded AdePrint logo rendered via GS v 0 raster graphics (sized for 58mm or 80mm)
// - Version 6.0 header, printer info, paper width, OS, timestamp, and physical status
// - Paper feed and optional GS V B 0 cutter command (works on Windows, macOS, and Linux).
func BuildTestTicketESCPOS(label, driverType, target, status string, paperWidth int, autoCut bool) []byte {
	if label == "" {
		label = target
	}
	if status == "" {
		status = "OK"
	}
	if paperWidth < 32 || paperWidth > 150 {
		paperWidth = 80
	}

	// Scale logo & separator proportionally to the configured millimeter width.
	logoWidth := ((paperWidth * 28 / 10) / 8) * 8
	if logoWidth < 120 {
		logoWidth = 120
	} else if logoWidth > 320 {
		logoWidth = 320
	}
	lineWidth := (paperWidth * 54) / 100
	if lineWidth < 24 {
		lineWidth = 24
	} else if lineWidth > 64 {
		lineWidth = 64
	}
	sep := strings.Repeat("=", lineWidth)

	var buf bytes.Buffer
	// ESC @ : Initialize printer
	buf.Write([]byte{0x1B, 0x40})

	// ESC a 1 : Center align
	buf.Write([]byte{0x1B, 0x61, 0x01})

	// Print embedded logo sized to paper width
	if raster, err := pngToESCPOSRaster(embeddedLogoPNG, logoWidth); err == nil {
		buf.Write(raster)
		buf.WriteByte('\n')
	}

	// Bold + Double height title
	buf.Write([]byte{0x1B, 0x21, 0x18})
	buf.WriteString("ADEPRINT v6.0\n")
	// Normal text
	buf.Write([]byte{0x1B, 0x21, 0x00})
	buf.WriteString("PRUEBA DE IMPRESION\n")
	buf.WriteString(sep + "\n")

	// ESC a 0 : Left align
	buf.Write([]byte{0x1B, 0x61, 0x00})
	buf.WriteString(fmt.Sprintf("Impresora : %s\n", label))
	buf.WriteString(fmt.Sprintf("Papel     : %d mm\n", paperWidth))
	buf.WriteString(fmt.Sprintf("Conexion  : %s\n", humanDriver(driverType)))
	buf.WriteString(fmt.Sprintf("Destino   : %s\n", target))
	buf.WriteString(fmt.Sprintf("Sistema   : %s/%s\n", runtime.GOOS, runtime.GOARCH))
	buf.WriteString(fmt.Sprintf("Fecha     : %s\n", time.Now().Format("2006-01-02 15:04:05")))
	buf.WriteString(fmt.Sprintf("Estado    : %s\n", status))
	buf.WriteString(sep + "\n")

	// Center footer
	buf.Write([]byte{0x1B, 0x61, 0x01})
	buf.WriteString("Conexion verificada OK\n")

	// Feed paper past tear/cutter bar
	buf.WriteString("\n\n\n\n")

	// GS V B 0 : Feed and partial cut (universal ESC/POS cutter command)
	if autoCut {
		buf.Write([]byte{0x1D, 0x56, 0x42, 0x00})
	}

	return buf.Bytes()
}

// BuildTestPrintJob wraps BuildTestTicketESCPOS into a raw_base64 PrintJob.
func BuildTestPrintJob(jobID, alias, driverType, target, status string, paperWidth int, autoCut bool) PrintJob {
	raw := BuildTestTicketESCPOS(alias, driverType, target, status, paperWidth, autoCut)
	return PrintJob{
		JobID:        jobID,
		PrinterAlias: alias,
		Source:       "gui_test",
		Format:       "raw_base64",
		Payload:      base64.StdEncoding.EncodeToString(raw),
		ExpiresAt:    time.Now().Add(1 * time.Minute).Unix(),
		Cut:          BoolPtr(autoCut),
	}
}

func humanDriver(d string) string {
	switch d {
	case "escpos_tcp":
		return "Red TCP (:9100)"
	case "escpos_usb":
		return "USB Raw (sin driver)"
	case "os_raw":
		return "Cola SO (Raw)"
	default:
		return d
	}
}

// pngToESCPOSRaster decodes a PNG, resizes it to maxWidth pixels (multiple of 8),
// converts it to 1-bit monochrome, and encodes it using GS v 0 (0x1D 0x76 0x30 0x00).
func pngToESCPOSRaster(pngData []byte, maxWidth int) ([]byte, error) {
	img, _, err := image.Decode(bytes.NewReader(pngData))
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= 0 || srcH <= 0 {
		return nil, fmt.Errorf("empty image")
	}

	dstW := srcW
	if maxWidth > 0 && dstW > maxWidth {
		dstW = maxWidth
	}
	// Width must be a multiple of 8 for GS v 0
	dstW = (dstW / 8) * 8
	if dstW < 8 {
		dstW = 8
	}
	dstH := int(float64(srcH) * (float64(dstW) / float64(srcW)))
	if dstH < 1 {
		dstH = 1
	}

	widthBytes := dstW / 8
	var out bytes.Buffer
	// GS v 0 m xL xH yL yH (m=0 normal density)
	out.Write([]byte{
		0x1D, 0x76, 0x30, 0x00,
		byte(widthBytes & 0xFF), byte((widthBytes >> 8) & 0xFF),
		byte(dstH & 0xFF), byte((dstH >> 8) & 0xFF),
	})

	row := make([]byte, widthBytes)
	for y := 0; y < dstH; y++ {
		for i := range row {
			row[i] = 0
		}
		srcY := b.Min.Y + (y*srcH)/dstH
		for x := 0; x < dstW; x++ {
			srcX := b.Min.X + (x*srcW)/dstW
			r, g, bl, a := img.At(srcX, srcY).RGBA()
			// Transparent pixels stay white; dark opaque pixels print black
			if a < 0x8000 {
				continue
			}
			// Perceptual luminance in 0..65535
			lum := (299*r + 587*g + 114*bl) / 1000
			if lum < 0xA000 {
				row[x/8] |= 1 << uint(7-(x%8))
			}
		}
		out.Write(row)
	}
	return out.Bytes(), nil
}

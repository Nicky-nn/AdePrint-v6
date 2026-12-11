package printer

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

const (
	maxDownloadBytes = 20 * 1024 * 1024 // 20 MB safety limit for remote PDF/image URLs
	rasterChunkRows  = 256              // Print raster in vertical bands so budget thermal printers never overflow RAM
)

// paperDotsWidth converts millimeter paper width into printable thermal dots (203 DPI ≈ 8 dots/mm,
// minus typical side margins: 80mm -> 576 dots, 58mm -> 384 dots).
func paperDotsWidth(paperWidthMM int) int {
	if paperWidthMM < 32 || paperWidthMM > 150 {
		paperWidthMM = 80
	}
	var dots int
	switch paperWidthMM {
	case 58:
		dots = 384
	case 80:
		dots = 576
	default:
		// Printable area is ~7.2 dots/mm on 203 DPI thermal heads
		dots = (paperWidthMM * 72) / 10
	}
	dots = (dots / 8) * 8
	if dots < 192 {
		dots = 192
	}
	return dots
}

// BuildSmartESCPOSPayload inspects the PrintJob (text, raw ESC/POS, base64 image, base64 PDF,
// data URI, or HTTP/HTTPS URL to a PDF or image) and converts it into ready-to-print ESC/POS bytes
// sized to the printer's paperWidthMM.
func BuildSmartESCPOSPayload(ctx context.Context, job PrintJob, paperWidthMM int, defaultAutoCut bool) ([]byte, error) {
	copies := job.Copies
	if copies <= 0 {
		copies = 1
	}

	shouldCut := defaultAutoCut
	if job.Cut != nil {
		shouldCut = *job.Cut
	}

	format := strings.ToLower(strings.TrimSpace(job.Format))
	payload := strings.TrimSpace(job.Payload)
	targetURL := strings.TrimSpace(job.URL)

	// If URL was put directly into payload (e.g. {"payload": "https://.../factura.pdf"})
	if targetURL == "" && (strings.HasPrefix(payload, "http://") || strings.HasPrefix(payload, "https://")) &&
		(format == "" || format == "auto" || format == "url" || format == "pdf_url" || format == "image_url") {
		targetURL = payload
	}

	var unit []byte
	var err error

	switch format {
	case "raw_base64", "escpos_base64":
		unit, err = base64.StdEncoding.DecodeString(stripDataURI(payload))
		if err != nil {
			return nil, fmt.Errorf("decode base64 escpos payload: %w", err)
		}

	case "escpos_text", "text":
		unit = buildTextESCPOS(job.Payload, shouldCut, job.OpenDrawer)

	case "pdf_base64", "pdf":
		raw, decErr := base64.StdEncoding.DecodeString(stripDataURI(payload))
		if decErr != nil {
			return nil, fmt.Errorf("decode pdf_base64: %w", decErr)
		}
		unit, err = pdfBytesToESCPOS(ctx, raw, paperWidthMM, shouldCut, job.OpenDrawer)

	case "image_base64", "image":
		raw, decErr := base64.StdEncoding.DecodeString(stripDataURI(payload))
		if decErr != nil {
			return nil, fmt.Errorf("decode image_base64: %w", decErr)
		}
		unit, err = imageBytesToESCPOS(raw, paperWidthMM, shouldCut, job.OpenDrawer, true)

	case "url", "pdf_url", "image_url":
		if targetURL == "" {
			return nil, errors.New("url is required for url/pdf_url/image_url format")
		}
		unit, err = urlToESCPOS(ctx, targetURL, paperWidthMM, shouldCut, job.OpenDrawer)

	case "", "auto":
		// Smart auto-detection!
		switch {
		case targetURL != "":
			unit, err = urlToESCPOS(ctx, targetURL, paperWidthMM, shouldCut, job.OpenDrawer)

		case strings.HasPrefix(payload, "data:application/pdf;base64,"):
			raw, decErr := base64.StdEncoding.DecodeString(stripDataURI(payload))
			if decErr != nil {
				return nil, fmt.Errorf("decode data URI pdf: %w", decErr)
			}
			unit, err = pdfBytesToESCPOS(ctx, raw, paperWidthMM, shouldCut, job.OpenDrawer)

		case strings.HasPrefix(payload, "data:image/"):
			raw, decErr := base64.StdEncoding.DecodeString(stripDataURI(payload))
			if decErr != nil {
				return nil, fmt.Errorf("decode data URI image: %w", decErr)
			}
			unit, err = imageBytesToESCPOS(raw, paperWidthMM, shouldCut, job.OpenDrawer, true)

		case looksLikePDFBase64(payload):
			raw, decErr := base64.StdEncoding.DecodeString(payload)
			if decErr == nil && isPDFBytes(raw) {
				unit, err = pdfBytesToESCPOS(ctx, raw, paperWidthMM, shouldCut, job.OpenDrawer)
			} else {
				unit = buildTextESCPOS(job.Payload, shouldCut, job.OpenDrawer)
			}

		case looksLikeImageBase64(payload):
			raw, decErr := base64.StdEncoding.DecodeString(payload)
			if decErr == nil && isImageBytes(raw) {
				unit, err = imageBytesToESCPOS(raw, paperWidthMM, shouldCut, job.OpenDrawer, true)
			} else {
				unit = buildTextESCPOS(job.Payload, shouldCut, job.OpenDrawer)
			}

		default:
			unit = buildTextESCPOS(job.Payload, shouldCut, job.OpenDrawer)
		}

	default:
		return nil, fmt.Errorf("unsupported format %q", job.Format)
	}

	if err != nil {
		return nil, err
	}

	if copies == 1 {
		return unit, nil
	}
	var all bytes.Buffer
	for i := 0; i < copies; i++ {
		all.Write(unit)
	}
	return all.Bytes(), nil
}

func buildTextESCPOS(text string, cut, openDrawer bool) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0x1B, 0x40}) // ESC @ initialize
	buf.WriteString(text)
	if !strings.HasSuffix(text, "\n") {
		buf.WriteByte('\n')
	}
	buf.WriteString("\n\n\n")
	if cut {
		buf.Write([]byte{0x1D, 0x56, 0x42, 0x00}) // GS V B 0 partial cut
	}
	if openDrawer {
		buf.Write([]byte{0x1B, 0x70, 0x00, 0x19, 0xFA}) // ESC p kick cash drawer
	}
	return buf.Bytes()
}

func urlToESCPOS(ctx context.Context, rawURL string, paperWidthMM int, cut, openDrawer bool) ([]byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, fmt.Errorf("invalid url %q: %w", rawURL, err)
	}
	req.Header.Set("User-Agent", "AdePrint/6.0")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("download %s: %w", rawURL, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("download %s returned HTTP %d", rawURL, resp.StatusCode)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxDownloadBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", rawURL, err)
	}
	if len(data) > maxDownloadBytes {
		return nil, fmt.Errorf("remote file exceeds 20 MB limit")
	}
	if len(data) == 0 {
		return nil, errors.New("remote file is empty")
	}

	// Detect content type by magic bytes first (far more reliable than HTTP headers)
	if isPDFBytes(data) {
		return pdfBytesToESCPOS(ctx, data, paperWidthMM, cut, openDrawer)
	}
	if isImageBytes(data) {
		return imageBytesToESCPOS(data, paperWidthMM, cut, openDrawer, true)
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "pdf") {
		return pdfBytesToESCPOS(ctx, data, paperWidthMM, cut, openDrawer)
	}
	if strings.Contains(ct, "image/") {
		return imageBytesToESCPOS(data, paperWidthMM, cut, openDrawer, true)
	}
	if strings.Contains(ct, "text/plain") {
		return buildTextESCPOS(string(data), cut, openDrawer), nil
	}

	return nil, fmt.Errorf("unsupported remote content type (%s) from %s", ct, rawURL)
}

func pdfBytesToESCPOS(ctx context.Context, pdfData []byte, paperWidthMM int, cut, openDrawer bool) ([]byte, error) {
	pagePNGs, err := renderPDFToPNGs(ctx, pdfData)
	if err != nil {
		return nil, err
	}
	if len(pagePNGs) == 0 {
		return nil, errors.New("PDF rendered zero pages")
	}

	maxDots := paperDotsWidth(paperWidthMM)
	var buf bytes.Buffer
	buf.Write([]byte{0x1B, 0x40})       // ESC @ initialize
	buf.Write([]byte{0x1B, 0x61, 0x01}) // ESC a 1 center

	for _, pngBytes := range pagePNGs {
		// Use sharp thresholding (dither=false) for PDF text/barcodes/QR clarity
		raster, err := imageToESCPOSRasterBands(pngBytes, maxDots, false)
		if err != nil {
			return nil, fmt.Errorf("convert pdf page to raster: %w", err)
		}
		buf.Write(raster)
		buf.WriteByte('\n')
	}

	buf.WriteString("\n\n\n")
	if cut {
		buf.Write([]byte{0x1D, 0x56, 0x42, 0x00})
	}
	if openDrawer {
		buf.Write([]byte{0x1B, 0x70, 0x00, 0x19, 0xFA})
	}
	return buf.Bytes(), nil
}

func imageBytesToESCPOS(imgData []byte, paperWidthMM int, cut, openDrawer, dither bool) ([]byte, error) {
	maxDots := paperDotsWidth(paperWidthMM)
	raster, err := imageToESCPOSRasterBands(imgData, maxDots, dither)
	if err != nil {
		return nil, err
	}

	var buf bytes.Buffer
	buf.Write([]byte{0x1B, 0x40})       // ESC @ initialize
	buf.Write([]byte{0x1B, 0x61, 0x01}) // ESC a 1 center
	buf.Write(raster)
	buf.WriteString("\n\n\n")
	if cut {
		buf.Write([]byte{0x1D, 0x56, 0x42, 0x00})
	}
	if openDrawer {
		buf.Write([]byte{0x1B, 0x70, 0x00, 0x19, 0xFA})
	}
	return buf.Bytes(), nil
}

// imageToESCPOSRasterBands decodes PNG/JPEG/GIF, scales to targetWidth dots (preserving aspect ratio),
// optionally applies Floyd-Steinberg dithering, trims empty bottom whitespace on PDFs, and emits
// GS v 0 raster commands in vertical bands of <= 256 rows.
func imageToESCPOSRasterBands(imgData []byte, targetWidth int, dither bool) ([]byte, error) {
	img, _, err := image.Decode(bytes.NewReader(imgData))
	if err != nil {
		return nil, fmt.Errorf("decode image: %w", err)
	}
	b := img.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= 0 || srcH <= 0 {
		return nil, errors.New("empty image")
	}

	dstW := targetWidth
	if srcW < dstW {
		dstW = srcW
	}
	dstW = (dstW / 8) * 8
	if dstW < 8 {
		dstW = 8
	}
	dstH := int(float64(srcH) * (float64(dstW) / float64(srcW)))
	if dstH < 1 {
		dstH = 1
	}

	// Build grayscale buffer (0 = black, 255 = white) with area-averaged downsampling
	gray := make([]float64, dstW*dstH)
	for y := 0; y < dstH; y++ {
		y0 := b.Min.Y + (y*srcH)/dstH
		y1 := b.Min.Y + ((y+1)*srcH)/dstH
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < dstW; x++ {
			x0 := b.Min.X + (x*srcW)/dstW
			x1 := b.Min.X + ((x+1)*srcW)/dstW
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var sum float64
			var cnt float64
			for sy := y0; sy < y1 && sy < b.Max.Y; sy++ {
				for sx := x0; sx < x1 && sx < b.Max.X; sx++ {
					r, g, bl, a := img.At(sx, sy).RGBA()
					// Alpha blend over white paper
					alpha := float64(a) / 65535.0
					lum := (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(bl)) / 257.0
					blended := lum*alpha + 255.0*(1.0-alpha)
					sum += blended
					cnt++
				}
			}
			if cnt > 0 {
				gray[y*dstW+x] = sum / cnt
			} else {
				gray[y*dstW+x] = 255.0
			}
		}
	}

	// Convert grayscale to 1-bit monochrome rows
	widthBytes := dstW / 8
	bitmap := make([]byte, dstH*widthBytes)
	lastNonEmptyRow := dstH - 1

	if dither {
		// Floyd-Steinberg error diffusion for photos/logos
		for y := 0; y < dstH; y++ {
			for x := 0; x < dstW; x++ {
				idx := y*dstW + x
				oldVal := gray[idx]
				var newVal float64
				if oldVal < 160.0 {
					newVal = 0.0
					bitmap[y*widthBytes+x/8] |= 1 << uint(7-(x%8))
				} else {
					newVal = 255.0
				}
				errVal := oldVal - newVal
				if x+1 < dstW {
					gray[idx+1] += errVal * 7.0 / 16.0
				}
				if y+1 < dstH {
					if x > 0 {
						gray[(y+1)*dstW+(x-1)] += errVal * 3.0 / 16.0
					}
					gray[(y+1)*dstW+x] += errVal * 5.0 / 16.0
					if x+1 < dstW {
						gray[(y+1)*dstW+(x+1)] += errVal * 1.0 / 16.0
					}
				}
			}
		}
	} else {
		// Crisp threshold for PDF documents, barcodes & QR codes
		lastNonEmptyRow = 0
		for y := 0; y < dstH; y++ {
			rowHasInk := false
			for x := 0; x < dstW; x++ {
				if gray[y*dstW+x] < 190.0 {
					bitmap[y*widthBytes+x/8] |= 1 << uint(7-(x%8))
					rowHasInk = true
				}
			}
			if rowHasInk {
				lastNonEmptyRow = y
			}
		}
		// Trim trailing blank white margin on PDFs (keep 16px breathing room)
		trimH := lastNonEmptyRow + 16
		if trimH < dstH && trimH > 0 {
			dstH = trimH
		}
	}

	// Emit GS v 0 bands (max 256 rows per command)
	var out bytes.Buffer
	for startY := 0; startY < dstH; startY += rasterChunkRows {
		bandH := rasterChunkRows
		if startY+bandH > dstH {
			bandH = dstH - startY
		}
		out.Write([]byte{
			0x1D, 0x76, 0x30, 0x00,
			byte(widthBytes & 0xFF), byte((widthBytes >> 8) & 0xFF),
			byte(bandH & 0xFF), byte((bandH >> 8) & 0xFF),
		})
		out.Write(bitmap[startY*widthBytes : (startY+bandH)*widthBytes])
	}
	return out.Bytes(), nil
}

// renderPDFToPNGs renders all pages of a PDF to 203-DPI PNG images using the best available
// cross-platform renderer (pdftoppm -> mutool -> gs -> macOS sips -> Windows WinRT PdfDocument).
func renderPDFToPNGs(ctx context.Context, pdfData []byte) ([][]byte, error) {
	tmpDir, err := os.MkdirTemp("", "adeprint-pdf-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	pdfPath := filepath.Join(tmpDir, "input.pdf")
	if err := os.WriteFile(pdfPath, pdfData, 0o600); err != nil {
		return nil, err
	}

	// 1. pdftoppm (Poppler — multi-page, macOS/Linux/Windows)
	if bin := findBinary("pdftoppm", "/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm", "/usr/bin/pdftoppm"); bin != "" {
		outPrefix := filepath.Join(tmpDir, "page")
		cmd := exec.CommandContext(ctx, bin, "-png", "-r", "203", pdfPath, outPrefix)
		if out, err := cmd.CombinedOutput(); err == nil {
			if pages, rErr := readSortedPNGs(tmpDir, "page*.png"); rErr == nil && len(pages) > 0 {
				return pages, nil
			}
		} else {
			_ = out
		}
	}

	// 2. mutool (MuPDF — multi-page, macOS/Linux/Windows)
	if bin := findBinary("mutool", "/opt/homebrew/bin/mutool", "/usr/local/bin/mutool", "/usr/bin/mutool"); bin != "" {
		outPattern := filepath.Join(tmpDir, "page-%03d.png")
		cmd := exec.CommandContext(ctx, bin, "draw", "-F", "png", "-r", "203", "-o", outPattern, pdfPath)
		if err := cmd.Run(); err == nil {
			if pages, rErr := readSortedPNGs(tmpDir, "page-*.png"); rErr == nil && len(pages) > 0 {
				return pages, nil
			}
		}
	}

	// 3. Ghostscript (gs / gswin64c — multi-page)
	if bin := findBinary("gs", "gswin64c", "/opt/homebrew/bin/gs", "/usr/local/bin/gs", "/usr/bin/gs"); bin != "" {
		outPattern := filepath.Join(tmpDir, "page-%03d.png")
		cmd := exec.CommandContext(ctx, bin, "-dNOPAUSE", "-dBATCH", "-sDEVICE=pnggray", "-r203", "-sOutputFile="+outPattern, pdfPath)
		if err := cmd.Run(); err == nil {
			if pages, rErr := readSortedPNGs(tmpDir, "page-*.png"); rErr == nil && len(pages) > 0 {
				return pages, nil
			}
		}
	}

	// 4. macOS built-in fallback: /usr/bin/sips (ships on every Mac, zero install!)
	if runtime.GOOS == "darwin" {
		outPath := filepath.Join(tmpDir, "page-001.png")
		cmd := exec.CommandContext(ctx, "/usr/bin/sips", "-s", "format", "png", pdfPath, "--out", outPath)
		if out, err := cmd.CombinedOutput(); err == nil {
			if raw, rErr := os.ReadFile(outPath); rErr == nil && len(raw) > 0 {
				return [][]byte{raw}, nil
			}
		} else {
			return nil, fmt.Errorf("macOS sips PDF render failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}
	}

	// 5. Windows 10/11 built-in fallback: WinRT Windows.Data.Pdf.PdfDocument via PowerShell
	if runtime.GOOS == "windows" {
		psScript := fmt.Sprintf(`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
function Await($task, $resultType) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`+"`1"+`' })[0]
  $t = $asTask.MakeGenericMethod($resultType).Invoke($null, @($task))
  $t.Wait(); return $t.Result
}
function AwaitAction($task) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  $t = $asTask.Invoke($null, @($task)); $t.Wait()
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('%s')) ([Windows.Storage.StorageFile])
$pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
for ($i = 0; $i -lt $pdf.PageCount; $i++) {
  $page = $pdf.GetPage($i)
  $outFile = Join-Path '%s' ("page-{0:D3}.png" -f ($i + 1))
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  AwaitAction ($page.RenderToStreamAsync($stream))
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = Await ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
  $bytes = New-Object byte[] $stream.Size
  $reader.ReadBytes($bytes)
  [System.IO.File]::WriteAllBytes($outFile, $bytes)
  $page.Dispose()
}
`, strings.ReplaceAll(pdfPath, "'", "''"), strings.ReplaceAll(tmpDir, "'", "''"))
		cmd := exec.CommandContext(ctx, "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript)
		if out, err := cmd.CombinedOutput(); err == nil {
			if pages, rErr := readSortedPNGs(tmpDir, "page-*.png"); rErr == nil && len(pages) > 0 {
				return pages, nil
			}
		} else {
			return nil, fmt.Errorf("windows PDF render failed: %v (%s)", err, strings.TrimSpace(string(out)))
		}
	}

	return nil, errors.New("no PDF renderer found (install poppler/pdftoppm, mutool, or ghostscript)")
}

func findBinary(candidates ...string) string {
	for _, c := range candidates {
		if strings.Contains(c, "/") || strings.Contains(c, `\`) {
			if _, err := os.Stat(c); err == nil {
				return c
			}
		} else if p, err := exec.LookPath(c); err == nil {
			return p
		}
	}
	return ""
}

func readSortedPNGs(dir, pattern string) ([][]byte, error) {
	matches, err := filepath.Glob(filepath.Join(dir, pattern))
	if err != nil {
		return nil, err
	}
	sort.Strings(matches)
	pages := make([][]byte, 0, len(matches))
	for _, p := range matches {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		if len(b) > 0 {
			pages = append(pages, b)
		}
	}
	return pages, nil
}

func stripDataURI(s string) string {
	if idx := strings.Index(s, ";base64,"); idx >= 0 {
		return strings.TrimSpace(s[idx+8:])
	}
	return strings.TrimSpace(s)
}

func isPDFBytes(b []byte) bool {
	return len(b) >= 5 && bytes.HasPrefix(b, []byte("%PDF-"))
}

func isImageBytes(b []byte) bool {
	if len(b) < 4 {
		return false
	}
	// PNG
	if bytes.HasPrefix(b, []byte{0x89, 0x50, 0x4E, 0x47}) {
		return true
	}
	// JPEG
	if b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF {
		return true
	}
	// GIF
	if bytes.HasPrefix(b, []byte("GIF8")) {
		return true
	}
	return false
}

func looksLikePDFBase64(s string) bool {
	return len(s) > 20 && strings.HasPrefix(s, "JVBERi0")
}

func looksLikeImageBase64(s string) bool {
	return len(s) > 20 && (strings.HasPrefix(s, "iVBORw0") || strings.HasPrefix(s, "/9j/") || strings.HasPrefix(s, "R0lGOD"))
}

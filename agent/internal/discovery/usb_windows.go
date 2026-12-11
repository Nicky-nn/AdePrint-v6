//go:build windows

package discovery

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	setupapiDLL                          = windows.NewLazySystemDLL("setupapi.dll")
	procSetupDiGetClassDevsW             = setupapiDLL.NewProc("SetupDiGetClassDevsW")
	procSetupDiEnumDeviceInterfaces      = setupapiDLL.NewProc("SetupDiEnumDeviceInterfaces")
	procSetupDiGetDeviceInterfaceDetailW = setupapiDLL.NewProc("SetupDiGetDeviceInterfaceDetailW")
	procSetupDiDestroyDeviceInfoList     = setupapiDLL.NewProc("SetupDiDestroyDeviceInfoList")
)

const (
	digcfPresent         = 0x00000002
	digcfDeviceInterface = 0x00000010
)

// GUID_DEVINTERFACE_USBPRINT = {28d78fad-5a12-11d1-ae5b-0000f803a8c2}
// Windows loads usbprint.sys automatically for any USB Printer Class (0x07) device
// without installing any vendor driver.
var guidDevInterfaceUSBPrint = windows.GUID{
	Data1: 0x28d78fad,
	Data2: 0x5a12,
	Data3: 0x11d1,
	Data4: [8]byte{0xae, 0x5b, 0x00, 0x00, 0xf8, 0x03, 0xa8, 0xc2},
}

type spDeviceInterfaceData struct {
	cbSize             uint32
	interfaceClassGUID windows.GUID
	flags              uint32
	reserved           uintptr
}

func detectLocalPrinters(ctx context.Context) []DetectedPrinter {
	var found []DetectedPrinter

	// 1. Driverless USB printers via Windows native USBPRINT interface
	usbPaths := enumerateWindowsUSBPrint()
	for idx, devPath := range usbPaths {
		label := formatWindowsUSBName(devPath, idx+1)
		found = append(found, DetectedPrinter{
			ID:             fmt.Sprintf("usbprint_%d", idx+1),
			Name:           label,
			DriverType:     "escpos_usb",
			Target:         devPath,
			Transport:      "usb_raw",
			Status:         "online",
			Detail:         "USB directo sin driver (USBPRINT)",
			Driverless:     true,
			SuggestedAlias: fmt.Sprintf("usb_%d", idx+1),
		})
	}

	// 2. Optional installed Windows printers (for shared/raw queue fallback)
	out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
		"Get-Printer | Select-Object -ExpandProperty Name").Output()
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			name := strings.TrimSpace(line)
			if name == "" {
				continue
			}
			lower := strings.ToLower(name)
			// Skip virtual Windows printers
			if strings.Contains(lower, "microsoft print to pdf") ||
				strings.Contains(lower, "microsoft xps") ||
				strings.Contains(lower, "onenote") ||
				strings.Contains(lower, "fax") {
				continue
			}
			found = append(found, DetectedPrinter{
				ID:             "win_" + sanitizeAlias(name),
				Name:           name + " (Windows)",
				DriverType:     "os_raw",
				Target:         `\\localhost\` + name,
				Transport:      "os_queue",
				Status:         "detected",
				Detail:         "Cola instalada en Windows",
				Driverless:     false,
				SuggestedAlias: sanitizeAlias(name),
			})
		}
	}

	return found
}

func enumerateWindowsUSBPrint() []string {
	hDevInfo, _, _ := procSetupDiGetClassDevsW.Call(
		uintptr(unsafe.Pointer(&guidDevInterfaceUSBPrint)),
		0,
		0,
		uintptr(digcfPresent|digcfDeviceInterface),
	)
	if hDevInfo == 0 || windows.Handle(hDevInfo) == windows.InvalidHandle {
		return nil
	}
	defer procSetupDiDestroyDeviceInfoList.Call(hDevInfo)

	var paths []string
	for index := uint32(0); ; index++ {
		var ifData spDeviceInterfaceData
		ifData.cbSize = uint32(unsafe.Sizeof(ifData))

		ret, _, _ := procSetupDiEnumDeviceInterfaces.Call(
			hDevInfo,
			0,
			uintptr(unsafe.Pointer(&guidDevInterfaceUSBPrint)),
			uintptr(index),
			uintptr(unsafe.Pointer(&ifData)),
		)
		if ret == 0 {
			break
		}

		var requiredSize uint32
		procSetupDiGetDeviceInterfaceDetailW.Call(
			hDevInfo,
			uintptr(unsafe.Pointer(&ifData)),
			0,
			0,
			uintptr(unsafe.Pointer(&requiredSize)),
			0,
		)
		if requiredSize == 0 || requiredSize > 65536 {
			continue
		}

		buf := make([]byte, requiredSize)
		// SP_DEVICE_INTERFACE_DETAIL_DATA_W.cbSize is 8 on 64-bit Windows, 6 on 32-bit
		var detailCbSize uint32 = 8
		if unsafe.Sizeof(uintptr(0)) == 4 {
			detailCbSize = 6
		}
		*(*uint32)(unsafe.Pointer(&buf[0])) = detailCbSize

		ret, _, _ = procSetupDiGetDeviceInterfaceDetailW.Call(
			hDevInfo,
			uintptr(unsafe.Pointer(&ifData)),
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(requiredSize),
			0,
			0,
		)
		if ret == 0 {
			continue
		}

		// DevicePath UTF-16 string starts right after the 4-byte cbSize field
		u16Slice := unsafe.Slice((*uint16)(unsafe.Pointer(&buf[4])), (requiredSize-4)/2)
		devPath := syscall.UTF16ToString(u16Slice)
		if devPath != "" {
			paths = append(paths, devPath)
		}
	}
	return paths
}

func formatWindowsUSBName(devPath string, idx int) string {
	upper := strings.ToUpper(devPath)
	vid, pid := "", ""
	if i := strings.Index(upper, "VID_"); i >= 0 && i+8 <= len(upper) {
		vid = upper[i+4 : i+8]
	}
	if i := strings.Index(upper, "PID_"); i >= 0 && i+8 <= len(upper) {
		pid = upper[i+4 : i+8]
	}
	if vid != "" && pid != "" {
		return fmt.Sprintf("Impresora USB #%d (VID:%s PID:%s)", idx, vid, pid)
	}
	return fmt.Sprintf("Impresora USB #%d", idx)
}

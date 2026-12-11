package sysservice

import (
	"fmt"
	"os"
	"runtime"
	"strings"
)

func hostsFilePath() string {
	if runtime.GOOS == "windows" {
		sysRoot := os.Getenv("SystemRoot")
		if sysRoot == "" {
			sysRoot = `C:\Windows`
		}
		return sysRoot + `\System32\drivers\etc\hosts`
	}
	return "/etc/hosts"
}

// EnsureHostsEntry idempotently ensures "127.0.0.1 <domain>" exists in the OS hosts file.
func EnsureHostsEntry(domain string) error {
	if domain == "" {
		return nil
	}
	path := hostsFilePath()
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read hosts file %s: %w", path, err)
	}
	content := string(raw)
	for _, line := range strings.Split(content, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) >= 2 && fields[0] == "127.0.0.1" {
			for _, host := range fields[1:] {
				if strings.EqualFold(host, domain) {
					return nil // already present
				}
			}
		}
	}

	newline := "\n"
	if runtime.GOOS == "windows" {
		newline = "\r\n"
	}
	if len(content) > 0 && !strings.HasSuffix(content, "\n") {
		content += newline
	}
	content += fmt.Sprintf("127.0.0.1 %s # AdePrint Local Panel%s", domain, newline)
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return fmt.Errorf("write hosts file %s: %w", path, err)
	}
	return nil
}

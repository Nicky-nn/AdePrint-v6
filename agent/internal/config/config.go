package config

import (
	"os"
	"path/filepath"
	"runtime"
)

const (
	DefaultPort        = 7777
	DefaultRelayURL    = ""
	DefaultPanelDomain = "adeprint.localhost"
)

type Config struct {
	Port        int
	ConfigPath  string
	RelayURL    string
	PanelDomain string
}

func Load() Config {
	return Config{
		Port:        DefaultPort,
		ConfigPath:  envOr("ADEPRINT_CONFIG", defaultConfigPath()),
		RelayURL:    envOr("ADEPRINT_RELAY_URL", DefaultRelayURL),
		PanelDomain: envOr("ADEPRINT_PANEL_DOMAIN", DefaultPanelDomain),
	}
}

func defaultConfigPath() string {
	switch runtime.GOOS {
	case "windows":
		if pd := os.Getenv("ProgramData"); pd != "" {
			return filepath.Join(pd, "AdePrint", "config.json")
		}
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, "Library", "Application Support", "AdePrint", "config.json")
		}
		return "/Library/Application Support/AdePrint/config.json"
	default:
		if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
			return filepath.Join(cfgDir, "adeprint", "config.json")
		}
	}
	return filepath.Join(".", "data", "config.json")
}

func envOr(k, fallback string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return fallback
}

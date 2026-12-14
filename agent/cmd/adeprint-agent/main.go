package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"

	"github.com/adeprint/adeprint/agent/internal/cloud"
	"github.com/adeprint/adeprint/agent/internal/config"
	"github.com/adeprint/adeprint/agent/internal/discovery"
	"github.com/adeprint/adeprint/agent/internal/gui"
	"github.com/adeprint/adeprint/agent/internal/localtls"
	"github.com/adeprint/adeprint/agent/internal/printer"
	"github.com/adeprint/adeprint/agent/internal/store"
	"github.com/adeprint/adeprint/agent/internal/sysservice"
	"github.com/kardianos/service"
)

var version = "6.0"

type agentRunner struct {
	cfg config.Config

	mu          sync.Mutex
	httpServer  *http.Server
	port80Srv   *http.Server
	port443Srv  *http.Server
	engine      *printer.Engine
	store       *store.Store
}

func (a *agentRunner) Start(ctx context.Context) error {
	st, err := store.Open(a.cfg.ConfigPath)
	if err != nil {
		return fmt.Errorf("open agent config: %w", err)
	}
	a.mu.Lock()
	a.store = st
	a.mu.Unlock()

	if relay, ok, _ := st.GetState(ctx, "relay_url"); !ok || relay == "" {
		if a.cfg.RelayURL != "" {
			_ = st.SetState(ctx, "relay_url", a.cfg.RelayURL)
		}
	}

	var cloudCli *cloud.Client
	onHealth := func(reports []printer.PrinterHealth) {
		if cloudCli != nil && cloudCli.IsConnected() {
			_ = cloudCli.SendPrinterStatus(reports)
		}
	}

	engine := printer.NewEngine(st, nil, onHealth)
	cloudCli = cloud.NewClient(st, engine, a.cfg.Port)
	engine.SetOnJobDone(func(rep printer.JobReport) {
		// Report local/LAN prints to the server in background so client dashboards see full history & IP
		if rep.Channel != "cloud" && cloudCli != nil && cloudCli.IsConnected() {
			_ = cloudCli.SendJobReport(rep)
		}
	})
	scanner := discovery.NewScanner()

	a.mu.Lock()
	a.engine = engine
	a.mu.Unlock()

	go scanner.StartBackground(ctx, 60*time.Second)
	go cloudCli.RunWebSocketLoop(ctx)

	guiSrv := gui.NewServer(st, engine, scanner, cloudCli, a.cfg.Port, a.cfg.RelayURL)
	handler := guiSrv.Handler()

	// Best-effort loopback-only HTTPS (:443) + HTTP (:80) so https://adeprint.localhost
	// works cleanly without :7777 whenever running with permissions (service / admin / sudo).
	certDir := filepath.Join(filepath.Dir(a.cfg.ConfigPath), "certs")
	port443Active := false
	if certPaths, err := localtls.EnsureCerts(certDir, a.cfg.PanelDomain); err == nil {
		if ln443, err := net.Listen("tcp", "127.0.0.1:443"); err == nil {
			srv443 := &http.Server{
				Handler:           handler,
				ReadHeaderTimeout: 10 * time.Second,
			}
			a.mu.Lock()
			a.port443Srv = srv443
			a.mu.Unlock()
			port443Active = true
			go func() {
				_ = srv443.ServeTLS(ln443, certPaths.ServerCert, certPaths.ServerKey)
			}()
		}
	}

	port80Active := false
	if ln80, err := net.Listen("tcp", "127.0.0.1:80"); err == nil {
		h80 := handler
		if port443Active {
			targetHost := a.cfg.PanelDomain
			h80 = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				http.Redirect(w, r, "https://"+targetHost+r.URL.RequestURI(), http.StatusMovedPermanently)
			})
		}
		srv80 := &http.Server{
			Handler:           h80,
			ReadHeaderTimeout: 10 * time.Second,
		}
		a.mu.Lock()
		a.port80Srv = srv80
		a.mu.Unlock()
		port80Active = true
		go func() {
			_ = srv80.Serve(ln80)
		}()
	}

	addr := fmt.Sprintf(":%d", a.cfg.Port)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	a.mu.Lock()
	a.httpServer = httpSrv
	a.mu.Unlock()

	lanIP := discovery.GetLocalLANIP()
	switch {
	case port443Active:
		log.Printf("AdePrint v%s | Panel: https://%s (http://%s:%d) | LAN: http://%s:%d | config=%s",
			version, a.cfg.PanelDomain, a.cfg.PanelDomain, a.cfg.Port, lanIP, a.cfg.Port, a.cfg.ConfigPath)
	case port80Active:
		log.Printf("AdePrint v%s | Panel: http://%s (http://%s:%d) | LAN: http://%s:%d | config=%s",
			version, a.cfg.PanelDomain, a.cfg.PanelDomain, a.cfg.Port, lanIP, a.cfg.Port, a.cfg.ConfigPath)
	default:
		log.Printf("AdePrint v%s | Panel: http://%s:%d | LAN: http://%s:%d | config=%s",
			version, a.cfg.PanelDomain, a.cfg.Port, lanIP, a.cfg.Port, a.cfg.ConfigPath)
	}

	err = httpSrv.ListenAndServe()
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (a *agentRunner) Stop() {
	a.mu.Lock()
	httpSrv := a.httpServer
	port80Srv := a.port80Srv
	port443Srv := a.port443Srv
	engine := a.engine
	store := a.store
	a.mu.Unlock()

	if port443Srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = port443Srv.Shutdown(ctx)
		cancel()
	}
	if port80Srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = port80Srv.Shutdown(ctx)
		cancel()
	}
	if httpSrv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = httpSrv.Shutdown(ctx)
		cancel()
	}
	if engine != nil {
		engine.Close()
	}
	if store != nil {
		_ = store.Close()
	}
}

func main() {
	installFlag := flag.Bool("install", false, "install and start system service")
	uninstallFlag := flag.Bool("uninstall", false, "stop and uninstall system service")
	startFlag := flag.Bool("start", false, "start system service")
	stopFlag := flag.Bool("stop", false, "stop system service")
	statusFlag := flag.Bool("status", false, "show system service status")
	runFlag := flag.Bool("run", false, "run under system service manager")
	setupHosts := flag.Bool("setup-hosts", false, "register 127.0.0.1 panel domain in system hosts file")
	setupTLS := flag.Bool("setup-tls", false, "generate and trust local AdePrint HTTPS Root CA")
	openUI := flag.Bool("open-ui", false, "open local panel window (--app mode)")
	flag.Parse()

	cfg := config.Load()

	if *setupTLS {
		certDir := filepath.Join(filepath.Dir(cfg.ConfigPath), "certs")
		paths, err := localtls.EnsureCerts(certDir, cfg.PanelDomain)
		if err != nil {
			log.Fatalf("generate local TLS certs failed: %v", err)
		}
		if err := localtls.InstallTrust(paths.CACert); err != nil {
			log.Fatalf("trust local CA failed: %v", err)
		}
		log.Printf("Local HTTPS ready for https://%s (CA trusted: %s)", cfg.PanelDomain, paths.CACert)
		return
	}

	if *setupHosts {
		if err := sysservice.EnsureHostsEntry(cfg.PanelDomain); err != nil {
			log.Fatalf("setup hosts failed: %v", err)
		}
		log.Printf("hosts entry verified: 127.0.0.1 %s", cfg.PanelDomain)
		return
	}

	if *openUI {
		url := fmt.Sprintf("http://%s:%d", cfg.PanelDomain, cfg.Port)
		if err := launchDisguisedAppWindow(url); err != nil {
			log.Fatalf("open UI failed: %v", err)
		}
		return
	}

	runner := &agentRunner{cfg: cfg}

	switch {
	case *installFlag:
		_ = sysservice.EnsureHostsEntry(cfg.PanelDomain)
		certDir := filepath.Join(filepath.Dir(cfg.ConfigPath), "certs")
		if paths, err := localtls.EnsureCerts(certDir, cfg.PanelDomain); err == nil {
			_ = localtls.InstallTrust(paths.CACert)
		}
		if err := sysservice.HandleControl("install", runner); err != nil {
			log.Fatalf("install failed: %v", err)
		}
		log.Println("AdePrintAgent service installed and started.")
		return
	case *uninstallFlag:
		if err := sysservice.HandleControl("uninstall", runner); err != nil {
			log.Fatalf("uninstall failed: %v", err)
		}
		log.Println("AdePrintAgent service uninstalled.")
		return
	case *startFlag:
		if err := sysservice.HandleControl("start", runner); err != nil {
			log.Fatalf("start failed: %v", err)
		}
		return
	case *stopFlag:
		if err := sysservice.HandleControl("stop", runner); err != nil {
			log.Fatalf("stop failed: %v", err)
		}
		return
	case *statusFlag:
		if err := sysservice.HandleControl("status", runner); err != nil {
			log.Fatalf("status failed: %v", err)
		}
		return
	}

	if *runFlag || !service.Interactive() {
		if err := sysservice.HandleControl("run", runner); err != nil {
			log.Fatalf("service run failed: %v", err)
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		runner.Stop()
	}()

	if err := runner.Start(ctx); err != nil {
		log.Fatalf("agent error: %v", err)
	}
}

func launchDisguisedAppWindow(url string) error {
	switch runtime.GOOS {
	case "windows":
		for _, bin := range []string{"msedge.exe", "chrome.exe"} {
			if path, err := exec.LookPath(bin); err == nil {
				return exec.Command(path, "--app="+url).Start()
			}
		}
		return exec.Command("cmd", "/C", "start", "", "msedge", "--app="+url).Start()
	case "darwin":
		chromeApp := "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
		if _, err := os.Stat(chromeApp); err == nil {
			return exec.Command(chromeApp, "--app="+url).Start()
		}
		return exec.Command("open", url).Start()
	default:
		for _, bin := range []string{"google-chrome", "chromium", "chromium-browser", "microsoft-edge"} {
			if path, err := exec.LookPath(bin); err == nil {
				return exec.Command(path, "--app="+url).Start()
			}
		}
		return exec.Command("xdg-open", url).Start()
	}
}

package sysservice

import (
	"context"
	"fmt"
	"log"

	"github.com/kardianos/service"
)

type Runner interface {
	Start(ctx context.Context) error
	Stop()
}

type program struct {
	runner Runner
	cancel context.CancelFunc
}

func (p *program) Start(_ service.Service) error {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	go func() {
		if err := p.runner.Start(ctx); err != nil {
			log.Printf("[service] agent exited with error: %v", err)
		}
	}()
	return nil
}

func (p *program) Stop(_ service.Service) error {
	if p.cancel != nil {
		p.cancel()
	}
	p.runner.Stop()
	return nil
}

func NewService(runner Runner) (service.Service, error) {
	cfg := &service.Config{
		Name:        "AdePrintAgent",
		DisplayName: "AdePrint Print Agent",
		Description: "Servicio local de impresion multi-sucursal ESC/POS e IPP para AdePrint.",
		Arguments:   []string{"--run"},
	}
	return service.New(&program{runner: runner}, cfg)
}

func HandleControl(action string, runner Runner) error {
	svc, err := NewService(runner)
	if err != nil {
		return err
	}
	switch action {
	case "install":
		if err := svc.Install(); err != nil {
			return fmt.Errorf("install service: %w", err)
		}
		return svc.Start()
	case "uninstall":
		_ = svc.Stop()
		return svc.Uninstall()
	case "start":
		return svc.Start()
	case "stop":
		return svc.Stop()
	case "status":
		st, err := svc.Status()
		if err != nil {
			return err
		}
		log.Printf("Service status: %v", st)
		return nil
	default:
		return svc.Run()
	}
}

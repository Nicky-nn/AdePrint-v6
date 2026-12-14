package printer

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/adeprint/adeprint/agent/internal/store"
)

type LicenseGuardFunc func(ctx context.Context) error
type HealthChangeFunc func(reports []PrinterHealth)
type JobDoneFunc func(report JobReport)

type queuedJob struct {
	ctx    context.Context
	job    PrintJob
	resCh  chan PrintResult
}

type Engine struct {
	store       *store.Store
	guard       LicenseGuardFunc
	onHealth    HealthChangeFunc
	onJobDone   JobDoneFunc
	nowFn       func() time.Time

	mu      sync.Mutex
	queues  map[string]chan *queuedJob
	closed  bool
	wg      sync.WaitGroup
}

func NewEngine(st *store.Store, guard LicenseGuardFunc, onHealth HealthChangeFunc) *Engine {
	return &Engine{
		store:    st,
		guard:    guard,
		onHealth: onHealth,
		nowFn:    time.Now,
		queues:   make(map[string]chan *queuedJob),
	}
}

func (e *Engine) SetNowFunc(fn func() time.Time) {
	if fn != nil {
		e.nowFn = fn
	}
}

func (e *Engine) SetOnJobDone(fn JobDoneFunc) {
	e.onJobDone = fn
}

func (e *Engine) Close() {
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return
	}
	e.closed = true
	for _, ch := range e.queues {
		close(ch)
	}
	e.mu.Unlock()
	e.wg.Wait()
}

// Submit validates license, expiration, and deduplication, then enqueues the job
// into the independent FIFO goroutine for job.PrinterAlias.
func (e *Engine) Submit(ctx context.Context, job PrintJob) PrintResult {
	if job.JobID == "" || job.PrinterAlias == "" {
		return PrintResult{JobID: job.JobID, Status: "error", Error: "job_id and printer_alias are required"}
	}
	if e.guard != nil {
		if err := e.guard(ctx); err != nil {
			return PrintResult{JobID: job.JobID, Status: "error", Error: fmt.Sprintf("license blocked: %v", err)}
		}
	}

	now := e.nowFn().Unix()
	if job.ExpiresAt > 0 && now > job.ExpiresAt {
		return PrintResult{JobID: job.JobID, Status: "expired", Error: "job expired (now > expires_at)"}
	}

	mapping, ok, err := e.store.GetPrinterMapping(ctx, job.PrinterAlias)
	if err != nil {
		return PrintResult{JobID: job.JobID, Status: "error", Error: err.Error()}
	}
	if !ok || !mapping.Enabled {
		return PrintResult{JobID: job.JobID, Status: "error", Error: fmt.Sprintf("printer alias %q not configured or disabled", job.PrinterAlias)}
	}

	source := job.Source
	if source == "" {
		source = "local"
	}
	err = e.store.ReserveJob(ctx, store.PrintJobRecord{
		JobID:        job.JobID,
		PrinterAlias: job.PrinterAlias,
		Source:       source,
		Status:       "queued",
		ExpiresAt:    job.ExpiresAt,
	})
	if errors.Is(err, store.ErrDuplicateJob) {
		return PrintResult{JobID: job.JobID, Status: "already_printed"}
	}
	if err != nil {
		return PrintResult{JobID: job.JobID, Status: "error", Error: fmt.Sprintf("reserve job: %v", err)}
	}

	ch, err := e.getOrCreateQueue(job.PrinterAlias)
	if err != nil {
		_ = e.store.MarkJobResult(context.Background(), job.JobID, "failed", err.Error())
		return PrintResult{JobID: job.JobID, Status: "error", Error: err.Error()}
	}

	qj := &queuedJob{
		ctx:   ctx,
		job:   job,
		resCh: make(chan PrintResult, 1),
	}

	select {
	case ch <- qj:
	case <-ctx.Done():
		_ = e.store.MarkJobResult(context.Background(), job.JobID, "failed", "queue timeout")
		return PrintResult{JobID: job.JobID, Status: "error", Error: "printer queue congested"}
	}

	select {
	case res := <-qj.resCh:
		return res
	case <-ctx.Done():
		return PrintResult{JobID: job.JobID, Status: "error", Error: ctx.Err().Error()}
	}
}

func (e *Engine) getOrCreateQueue(alias string) (chan *queuedJob, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return nil, errors.New("print engine is shutting down")
	}
	if ch, ok := e.queues[alias]; ok {
		return ch, nil
	}
	ch := make(chan *queuedJob, 128)
	e.queues[alias] = ch
	e.wg.Add(1)
	go e.workerLoop(alias, ch)
	return ch, nil
}

func (e *Engine) workerLoop(alias string, ch chan *queuedJob) {
	defer e.wg.Done()
	for qj := range ch {
		res := e.executeJob(qj.ctx, alias, qj.job)
		qj.resCh <- res
	}
}

func (e *Engine) executeJob(ctx context.Context, alias string, job PrintJob) PrintResult {
	// Re-check expiration right before physical dispatch in case it waited in queue.
	if job.ExpiresAt > 0 && e.nowFn().Unix() > job.ExpiresAt {
		_ = e.store.MarkJobResult(context.Background(), job.JobID, "expired", "expired in queue")
		return PrintResult{JobID: job.JobID, Status: "expired", Error: "job expired while queued"}
	}

	mapping, ok, err := e.store.GetPrinterMapping(ctx, alias)
	if err != nil || !ok {
		msg := "printer mapping missing"
		if err != nil {
			msg = err.Error()
		}
		_ = e.store.MarkJobResult(context.Background(), job.JobID, "failed", msg)
		return PrintResult{JobID: job.JobID, Status: "error", Error: msg}
	}

	_ = e.store.MarkJobResult(context.Background(), job.JobID, "printing", "")

	var health PrinterHealth
	switch mapping.DriverType {
	case "escpos_tcp":
		health, err = PrintESCPOSOverTCP(ctx, mapping.Target, job, mapping.PaperWidth, mapping.AutoCut)
	case "escpos_usb", "os_raw":
		err = PrintRawUSB(ctx, mapping.Target, job, mapping.PaperWidth, mapping.AutoCut)
		if err == nil {
			health = PrinterHealth{Status: "online", Detail: "usb/raw ok"}
		} else {
			health = PrinterHealth{Status: "error", Detail: err.Error()}
		}
	default:
		err = fmt.Errorf("unsupported ESC/POS driver_type %q", mapping.DriverType)
		health = PrinterHealth{Status: "error", Detail: err.Error()}
	}

	_ = e.store.UpdatePrinterHealth(context.Background(), alias, health.Status, health.Detail)
	if e.onHealth != nil {
		e.onHealth([]PrinterHealth{{
			Alias:      alias,
			DriverType: mapping.DriverType,
			Status:     health.Status,
			Detail:     health.Detail,
		}})
	}

	if err != nil {
		_ = e.store.MarkJobResult(context.Background(), job.JobID, "failed", err.Error())
		e.emitJobDone(alias, job, "error", err.Error())
		return PrintResult{JobID: job.JobID, Status: "error", Error: err.Error()}
	}

	_ = e.store.MarkJobResult(context.Background(), job.JobID, "printed", "")
	e.emitJobDone(alias, job, "printed", "")
	return PrintResult{JobID: job.JobID, Status: "printed"}
}

func (e *Engine) emitJobDone(alias string, job PrintJob, status, errMsg string) {
	if e.onJobDone == nil {
		return
	}
	ch := "lan"
	if job.Source == "cloud" || job.Source == "superadmin" {
		ch = "cloud"
	} else if job.Source == "local" || job.Source == "gui_test" {
		ch = "local"
	}
	rep := JobReport{
		JobID:        job.JobID,
		PrinterAlias: alias,
		Source:       job.Source,
		ClientIP:     job.ClientIP,
		Channel:      ch,
		Status:       status,
		Error:        errMsg,
		PrintedAt:    e.nowFn().Unix(),
	}
	go e.onJobDone(rep)
}

// ProbeAllPrinters checks physical availability of all configured mappings.
func (e *Engine) ProbeAllPrinters(ctx context.Context) ([]PrinterHealth, error) {
	mappings, err := e.store.ListPrinterMappings(ctx)
	if err != nil {
		return nil, err
	}
	reports := make([]PrinterHealth, 0, len(mappings))
	for _, m := range mappings {
		if !m.Enabled {
			continue
		}
		var status, detail string
		switch m.DriverType {
		case "escpos_tcp":
			status, detail = ProbeESCPOSStatus(ctx, m.Target)
		default:
			status, detail = "online", "configured"
		}
		_ = e.store.UpdatePrinterHealth(ctx, m.Alias, status, detail)
		reports = append(reports, PrinterHealth{
			Alias:      m.Alias,
			DriverType: m.DriverType,
			Status:     status,
			Detail:     detail,
		})
	}
	if e.onHealth != nil && len(reports) > 0 {
		e.onHealth(reports)
	}
	return reports, nil
}

// TestDirectPrint sends a complete ESC/POS test ticket (with AdePrint logo & paper cut)
// directly to a driver+target without requiring it to be saved first.
func (e *Engine) TestDirectPrint(ctx context.Context, driverType, target, label string) error {
	if label == "" {
		label = target
	}
	job := BuildTestPrintJob(
		fmt.Sprintf("direct-test-%d", time.Now().UnixNano()),
		label,
		driverType,
		target,
		"OK",
		80,
		true,
	)
	switch driverType {
	case "escpos_tcp":
		_, err := PrintESCPOSOverTCP(ctx, target, job, 80, true)
		return err
	case "escpos_usb", "os_raw":
		return PrintRawUSB(ctx, target, job, 80, true)
	default:
		return fmt.Errorf("unsupported ESC/POS driver_type %q", driverType)
	}
}

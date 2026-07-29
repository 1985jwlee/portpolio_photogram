package main

// 메트릭과 상태 파일.
//
// 이 서비스는 HTTP 포트를 열지 않으므로 liveness 를 엔드포인트로 확인할 수 없다. 대신 주기적
// 으로 상태 파일을 쓰고, 컨테이너 헬스체크가 그 파일이 **신선한지** 본다. 오래된 파일은
// 루프가 멈췄다는 뜻이며, 이는 프로세스 생존 확인이 놓치는 실패다 — 프로세스는 살아 있고
// 아무것도 하지 않는 상태.

import (
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
)

type Metrics struct {
	Received      atomic.Int64
	Succeeded     atomic.Int64
	Failed        atomic.Int64
	Skipped       atomic.Int64
	Rejected      atomic.Int64
	Published     atomic.Int64
	PublishFailed atomic.Int64
	ElapsedMillis atomic.Int64
	QueueDepth    atomic.Int64
}

func NewMetrics() *Metrics { return &Metrics{} }

type ServiceState struct {
	Service     string    `json:"service"`
	Environment string    `json:"environment"`
	Status      string    `json:"status"`
	StartedAt   time.Time `json:"startedAt"`
	UpdatedAt   time.Time `json:"updatedAt"`

	Received      int64 `json:"received"`
	Succeeded     int64 `json:"succeeded"`
	Failed        int64 `json:"failed"`
	Skipped       int64 `json:"skipped"`
	Rejected      int64 `json:"rejected"`
	Published     int64 `json:"published"`
	PublishFailed int64 `json:"publishFailed"`
	QueueDepth    int64 `json:"queueDepth"`
}

type StateWriter struct {
	cfg       *Config
	metrics   *Metrics
	startedAt time.Time
}

func NewStateWriter(cfg *Config, metrics *Metrics) *StateWriter {
	return &StateWriter{cfg: cfg, metrics: metrics, startedAt: time.Now().UTC()}
}

// Write 는 임시 파일에 쓰고 rename 한다.
//
// 원자적 교체다. 직접 덮어쓰면 헬스체크가 반쯤 쓰인 파일을 읽고 JSON 파싱에 실패해,
// 실제로는 정상인 서비스를 비정상으로 보고한다.
func (w *StateWriter) Write(status string) error {
	state := ServiceState{
		Service: w.cfg.ServiceName, Environment: w.cfg.AppEnv, Status: status,
		StartedAt: w.startedAt, UpdatedAt: time.Now().UTC(),
		Received: w.metrics.Received.Load(), Succeeded: w.metrics.Succeeded.Load(),
		Failed: w.metrics.Failed.Load(), Skipped: w.metrics.Skipped.Load(),
		Rejected: w.metrics.Rejected.Load(), Published: w.metrics.Published.Load(),
		PublishFailed: w.metrics.PublishFailed.Load(), QueueDepth: w.metrics.QueueDepth.Load(),
	}

	body, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(w.cfg.StateFilePath), 0o755); err != nil {
		return err
	}
	tmp := w.cfg.StateFilePath + ".tmp"
	if err := os.WriteFile(tmp, body, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, w.cfg.StateFilePath)
}

func (w *StateWriter) Run(stop <-chan struct{}, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			_ = w.Write("stopped")
			return
		case <-ticker.C:
			if err := w.Write("running"); err != nil {
				slog.Warn("상태 파일 기록 실패", "error", err)
			}
		}
	}
}

// CheckStateFile 은 컨테이너 헬스체크(`media-service -healthcheck`)를 뒷받침한다.
// 존재가 아니라 신선도를 본다 — 멈춘 프로세스도 파일은 남긴다.
func CheckStateFile(path string, maxAge time.Duration) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if time.Since(info.ModTime()) > maxAge {
		return os.ErrDeadlineExceeded
	}
	return nil
}

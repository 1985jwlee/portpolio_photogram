package main

// 메트릭과 상태 파일.
//
// HTTP 포트가 없으므로 liveness 를 엔드포인트로 확인할 수 없다. 주기적으로 상태 파일을 쓰고
// 컨테이너 헬스체크가 그 파일의 **신선도**를 본다 — 멈춘 프로세스도 파일은 남기므로,
// 존재 확인만으로는 "살아 있지만 아무것도 안 하는" 상태를 놓친다.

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
	Processed     atomic.Int64
	Failed        atomic.Int64
	Rejected      atomic.Int64
	FannedOut     atomic.Int64
	Backfilled    atomic.Int64
	Removed       atomic.Int64
	PushDecisions atomic.Int64
	PullDecisions atomic.Int64
}

func NewMetrics() *Metrics { return &Metrics{} }

type ServiceState struct {
	Service     string    `json:"service"`
	Environment string    `json:"environment"`
	Status      string    `json:"status"`
	StartedAt   time.Time `json:"startedAt"`
	UpdatedAt   time.Time `json:"updatedAt"`

	Received   int64 `json:"received"`
	Processed  int64 `json:"processed"`
	Failed     int64 `json:"failed"`
	Rejected   int64 `json:"rejected"`
	FannedOut  int64 `json:"fannedOut"`
	Backfilled int64 `json:"backfilled"`
	Removed    int64 `json:"removed"`
	// push/pull 비율은 임계값이 적절한지 판단하는 근거다. pull 이 0 이면 임계가 너무 높고,
	// push 가 급감하면 스팸 계정이 팔로워를 부풀렸을 수 있다.
	PushDecisions int64 `json:"pushDecisions"`
	PullDecisions int64 `json:"pullDecisions"`
}

type StateWriter struct {
	cfg       *Config
	metrics   *Metrics
	startedAt time.Time
}

func NewStateWriter(cfg *Config, metrics *Metrics) *StateWriter {
	return &StateWriter{cfg: cfg, metrics: metrics, startedAt: time.Now().UTC()}
}

// Write 는 임시 파일에 쓰고 rename 한다. 원자적 교체가 아니면 헬스체크가 반쯤 쓰인 파일을
// 읽고 파싱에 실패해, 정상인 서비스를 비정상으로 보고한다.
func (w *StateWriter) Write(status string) error {
	state := ServiceState{
		Service: w.cfg.ServiceName, Environment: w.cfg.AppEnv, Status: status,
		StartedAt: w.startedAt, UpdatedAt: time.Now().UTC(),
		Received: w.metrics.Received.Load(), Processed: w.metrics.Processed.Load(),
		Failed: w.metrics.Failed.Load(), Rejected: w.metrics.Rejected.Load(),
		FannedOut: w.metrics.FannedOut.Load(), Backfilled: w.metrics.Backfilled.Load(),
		Removed:       w.metrics.Removed.Load(),
		PushDecisions: w.metrics.PushDecisions.Load(), PullDecisions: w.metrics.PullDecisions.Load(),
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

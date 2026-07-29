package main

// 오케스트레이터: 설정 → 인프라 → 파이프라인 → 실행 → 우아한 종료.
//
// 기동은 순서대로 의존성을 만들고 하나라도 못 쓰면 즉시 실패한다. 종료는 역순이다 —
// 새 작업 차단 → 진행 중 소진 → 연결 해제. 연결을 먼저 닫으면 아직 끝나지 않은 워커가
// 전부 실패하며 종료 로그가 에러로 뒤덮인다.

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"
)

const (
	stateWriteInterval = 30 * time.Second
	stateMaxAge        = 90 * time.Second
	shutdownGrace      = 25 * time.Second
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "상태 파일 신선도를 확인하고 종료한다 (컨테이너 헬스체크용)")
	flag.Parse()

	if *healthcheck {
		path := envDefault("STATE_FILE_PATH", "/msa-state/media-service-state.json")
		if err := CheckStateFile(path, stateMaxAge); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}

	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))

	if err := run(); err != nil {
		slog.Error("치명적 오류", "error", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := LoadConfig()
	if err != nil {
		return err
	}
	slog.Info("기동", "service", cfg.ServiceName, "environment", cfg.AppEnv)

	metrics := NewMetrics()

	repo, err := NewRepository(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer func() { _ = repo.Close() }()

	// 스키마를 먼저 맞춘다. 컨슈머가 붙은 뒤에 하면 그 사이 도착한 이벤트가 전부 실패한다.
	{
		mctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		err := repo.Migrate(mctx)
		cancel()
		if err != nil {
			return fmt.Errorf("스키마 마이그레이션 실패: %w", err)
		}
		slog.Info("마이그레이션 적용 완료")
	}

	objects, err := NewObjectStore(cfg)
	if err != nil {
		return err
	}

	producer, err := NewProducer(cfg, metrics)
	if err != nil {
		return err
	}
	defer producer.Close()

	handler := NewHandler(cfg, repo, objects, producer, metrics)
	pool := NewWorkerPool(cfg.WorkerQueueSize, handler.Handle, metrics)

	consumer, err := NewConsumer(cfg, pool, metrics)
	if err != nil {
		return err
	}
	defer func() { _ = consumer.Close() }()

	// 시그널 배선을 장기 실행 시작 전에 해둔다. 초기화 도중의 Ctrl-C 도 처리되어야 한다.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	stateStop := make(chan struct{})
	stateWriter := NewStateWriter(cfg, metrics)
	if err := stateWriter.Write("starting"); err != nil {
		slog.Warn("초기 상태 파일 기록 실패", "error", err)
	}
	go stateWriter.Run(stateStop, stateWriteInterval)

	pool.Start(ctx, cfg.WorkerCount)

	consumerDone := make(chan error, 1)
	go func() { consumerDone <- consumer.Run(ctx) }()

	slog.Info("실행 중", "workers", cfg.WorkerCount, "queueSize", cfg.WorkerQueueSize)

	select {
	case <-ctx.Done():
		slog.Info("종료 신호 수신")
	case err := <-consumerDone:
		if err != nil {
			slog.Error("컨슈머가 오류로 종료", "error", err)
		}
	}

	// 소진에 상한을 둔다. 없으면 멈춘 작업 하나가 오케스트레이터의 유예 시간을 넘겨
	// 결국 SIGKILL 로 쓰기 도중에 죽는다.
	drained := make(chan struct{})
	go func() {
		pool.Stop()
		close(drained)
	}()

	select {
	case <-drained:
		slog.Info("진행 중 작업 소진 완료")
	case <-time.After(shutdownGrace):
		slog.Warn("소진 시간 초과 — 작업을 남기고 종료")
	}

	close(stateStop)
	slog.Info("종료")
	return nil
}

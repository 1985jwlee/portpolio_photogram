package main

// 오케스트레이터: 설정 → 인프라 → 컨슈머 → 우아한 종료.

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
	shutdownGrace      = 20 * time.Second
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "상태 파일 신선도를 확인하고 종료한다 (컨테이너 헬스체크용)")
	flag.Parse()

	if *healthcheck {
		path := envDefault("STATE_FILE_PATH", "/msa-state/feed-service-state.json")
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
	slog.Info("기동", "service", cfg.ServiceName, "environment", cfg.AppEnv,
		"highFanoutThreshold", cfg.HighFanoutThreshold)

	metrics := NewMetrics()

	repo, err := NewRepository(cfg)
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

	cache, err := NewCache(cfg)
	if err != nil {
		return err
	}
	defer func() { _ = cache.Close() }()

	handler := NewHandler(cfg, repo, cache, metrics)

	consumer, err := NewConsumer(cfg, handler, metrics)
	if err != nil {
		return err
	}
	defer func() { _ = consumer.Close() }()

	// 시그널 배선을 장기 실행 시작 전에 해둔다 — 초기화 도중의 Ctrl-C 도 처리되어야 한다.
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	stateStop := make(chan struct{})
	stateWriter := NewStateWriter(cfg, metrics)
	if err := stateWriter.Write("starting"); err != nil {
		slog.Warn("초기 상태 파일 기록 실패", "error", err)
	}
	go stateWriter.Run(stateStop, stateWriteInterval)

	consumerDone := make(chan error, 1)
	go func() { consumerDone <- consumer.Run(ctx) }()

	slog.Info("실행 중")

	select {
	case <-ctx.Done():
		slog.Info("종료 신호 수신")
	case err := <-consumerDone:
		if err != nil {
			slog.Error("컨슈머가 오류로 종료", "error", err)
		}
	}

	// 컨슈머 루프가 현재 메시지를 끝내고 오프셋을 커밋할 시간을 준다. 즉시 끊으면 팬아웃
	// 중이던 배치가 절반만 반영되는데, 멱등하므로 재처리로 복구되긴 하나 불필요하다.
	select {
	case <-consumerDone:
	case <-time.After(shutdownGrace):
		slog.Warn("컨슈머 종료 대기 시간 초과")
	}

	close(stateStop)
	slog.Info("종료")
	return nil
}

package main

// 설정. 기동 시 1회 읽고 검증하며, 문제를 모아 한 번에 보고한다 — 재시작마다 하나씩
// 발견하게 만들지 않기 위해서다.

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	AppEnv      string
	ServiceName string

	KafkaBrokers  string
	ConsumerGroup string

	DatabaseURL string

	S3Endpoint  string
	S3AccessKey string
	S3SecretKey string
	S3Bucket    string
	S3UseSSL    bool

	WorkerCount     int
	WorkerQueueSize int
	MaxSourceBytes  int64

	StateFilePath  string
	DLQMaxAttempts int
}

// VariantSpec 은 생성할 파생본 규격이다.
//
// 원본보다 큰 변형본은 만들지 않는다(업스케일 금지) — 화질은 나아지지 않고 저장 비용과
// 전송량만 늘어난다. pipeline.go 에서 원본 크기와 비교해 건너뛴다.
type VariantSpec struct {
	Kind    string
	MaxEdge int
	Quality int
}

var VariantSpecs = []VariantSpec{
	{Kind: "THUMB", MaxEdge: 320, Quality: 80},
	{Kind: "SMALL", MaxEdge: 640, Quality: 82},
	{Kind: "MEDIUM", MaxEdge: 1080, Quality: 85},
	{Kind: "LARGE", MaxEdge: 1920, Quality: 88},
}

func requireEnv(key string) (string, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return "", fmt.Errorf("필수 환경변수 %s 가 비어 있다", key)
	}
	return v, nil
}

func envDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntDefault(key string, fallback int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("환경변수 %s 는 정수여야 한다 (입력값 %q)", key, raw)
	}
	return n, nil
}

func envBoolDefault(key string, fallback bool) bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if raw == "" {
		return fallback
	}
	return raw == "true" || raw == "1"
}

func LoadConfig() (*Config, error) {
	var problems []string
	collect := func(err error) {
		if err != nil {
			problems = append(problems, err.Error())
		}
	}

	c := &Config{
		AppEnv:      envDefault("APP_ENV", "development"),
		ServiceName: envDefault("SERVICE_NAME", "media-service"),
	}

	brokers, err := requireEnv("KAFKA_BROKERS")
	collect(err)
	c.KafkaBrokers = brokers

	dsn, err := requireEnv("DATABASE_URL")
	collect(err)
	c.DatabaseURL = dsn

	c.ConsumerGroup = envDefault("KAFKA_GROUP_ID", "photogram-media")
	if c.AppEnv != "production" {
		c.ConsumerGroup += "-dev"
	}

	c.S3Endpoint = envDefault("S3_ENDPOINT", "127.0.0.1:9000")
	c.S3AccessKey = envDefault("S3_ACCESS_KEY", "photogram")
	c.S3SecretKey = envDefault("S3_SECRET_KEY", "photogram")
	c.S3Bucket = envDefault("S3_BUCKET", "photogram")
	c.S3UseSSL = envBoolDefault("S3_USE_SSL", false)

	c.WorkerCount, err = envIntDefault("WORKER_COUNT", 4)
	collect(err)
	c.WorkerQueueSize, err = envIntDefault("WORKER_QUEUE_SIZE", 32)
	collect(err)

	maxMB, err := envIntDefault("MAX_SOURCE_MB", 20)
	collect(err)
	c.MaxSourceBytes = int64(maxMB) * 1024 * 1024

	c.StateFilePath = envDefault("STATE_FILE_PATH", "/msa-state/media-service-state.json")
	c.DLQMaxAttempts, err = envIntDefault("DLQ_MAX_ATTEMPTS", 3)
	collect(err)

	if c.WorkerCount < 1 {
		problems = append(problems, "WORKER_COUNT 는 1 이상이어야 한다")
	}

	if len(problems) > 0 {
		return nil, fmt.Errorf("설정이 올바르지 않다:\n  - %s", strings.Join(problems, "\n  - "))
	}
	return c, nil
}

func (c *Config) Topic(base string) string { return ResolveTopic(base, c.AppEnv) }

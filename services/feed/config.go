package main

// 설정. 기동 시 1회 읽고 검증하며 문제를 모아 한 번에 보고한다.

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
	RedisURL    string

	// 이 수를 넘는 팔로워를 가진 계정은 push 팬아웃 대상에서 제외한다.
	// 설정으로 빼둔 이유: 워크로드마다 손익분기가 다르고 운영 중 조정이 필요하다.
	HighFanoutThreshold int
	// 새 팔로워 타임라인에 채울 과거 게시물 수.
	BackfillLimit int
	// Redis 타임라인 sorted set 의 최대 길이.
	TimelineMaxLength int

	StateFilePath string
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

func LoadConfig() (*Config, error) {
	var problems []string
	collect := func(err error) {
		if err != nil {
			problems = append(problems, err.Error())
		}
	}

	c := &Config{
		AppEnv:      envDefault("APP_ENV", "development"),
		ServiceName: envDefault("SERVICE_NAME", "feed-service"),
	}

	brokers, err := requireEnv("KAFKA_BROKERS")
	collect(err)
	c.KafkaBrokers = brokers

	dsn, err := requireEnv("DATABASE_URL")
	collect(err)
	c.DatabaseURL = dsn

	c.RedisURL = envDefault("REDIS_URL", "redis://127.0.0.1:6379")

	c.ConsumerGroup = envDefault("KAFKA_GROUP_ID", "photogram-feed")
	if c.AppEnv != "production" {
		c.ConsumerGroup += "-dev"
	}

	c.HighFanoutThreshold, err = envIntDefault("HIGH_FANOUT_THRESHOLD", 5000)
	collect(err)
	c.BackfillLimit, err = envIntDefault("BACKFILL_LIMIT", 50)
	collect(err)
	c.TimelineMaxLength, err = envIntDefault("TIMELINE_MAX_LENGTH", 800)
	collect(err)

	c.StateFilePath = envDefault("STATE_FILE_PATH", "/msa-state/feed-service-state.json")

	if c.HighFanoutThreshold < 1 {
		problems = append(problems, "HIGH_FANOUT_THRESHOLD 는 1 이상이어야 한다")
	}

	if len(problems) > 0 {
		return nil, fmt.Errorf("설정이 올바르지 않다:\n  - %s", strings.Join(problems, "\n  - "))
	}
	return c, nil
}

func (c *Config) Topic(base string) string { return ResolveTopic(base, c.AppEnv) }

// RedisKeyPrefix 는 개발/운영이 한 Redis 인스턴스를 공유해도 충돌하지 않게 한다.
// api 의 RedisSchema 와 같은 규칙이어야 한다 — 다르면 api 가 읽는 키와 여기서 쓰는 키가
// 갈려서 캐시가 영원히 비어 보인다.
func (c *Config) RedisKeyPrefix() string {
	if c.AppEnv == "production" {
		return "photogram"
	}
	return "photogram.dev"
}

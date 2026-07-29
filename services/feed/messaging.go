package main

// Kafka 컨슈머.
//
// 네 토픽을 한 컨슈머 그룹으로 구독한다. 토픽마다 컨슈머를 두면 리밸런스가 각각 일어나고,
// 팔로우 이벤트와 게시 이벤트의 처리 순서를 조율할 수 없다.
//
// 실패 정책: 처리 → 안 되면 기록 → 오프셋 커밋. 커밋을 미루면 같은 독약 메시지를 영원히
// 재처리하고 파티션이 전진하지 않아, 한 건을 살리려다 그룹 전체가 갇힌다.

import (
	"context"
	"log/slog"
	"time"

	"github.com/confluentinc/confluent-kafka-go/v2/kafka"
)

type Consumer struct {
	cfg      *Config
	consumer *kafka.Consumer
	handler  *Handler
	metrics  *Metrics
}

func NewConsumer(cfg *Config, handler *Handler, metrics *Metrics) (*Consumer, error) {
	c, err := kafka.NewConsumer(&kafka.ConfigMap{
		"bootstrap.servers":  cfg.KafkaBrokers,
		"group.id":           cfg.ConsumerGroup,
		"auto.offset.reset":  "earliest",
		"enable.auto.commit": false,
		"session.timeout.ms": 30000,
		// 한 번에 가져오는 양을 제한한다. 팬아웃은 메시지당 비용이 커서, 큰 배치를 받으면
		// 세션 타임아웃 안에 처리를 못 끝내고 리밸런스가 반복된다.
		"max.poll.interval.ms": 300000,
	})
	if err != nil {
		return nil, err
	}
	return &Consumer{cfg: cfg, consumer: c, handler: handler, metrics: metrics}, nil
}

func (c *Consumer) Run(ctx context.Context) error {
	topics := []string{
		c.cfg.Topic(TopicPostCreated),
		c.cfg.Topic(TopicPostDeleted),
		c.cfg.Topic(TopicSocialFollowed),
		c.cfg.Topic(TopicSocialUnfollowed),
	}
	if err := c.consumer.SubscribeTopics(topics, nil); err != nil {
		return err
	}
	slog.Info("컨슈머 구독", "topics", topics, "group", c.cfg.ConsumerGroup)

	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}

		// 짧은 폴링 타임아웃 — 종료 신호를 브로커 폴링이 끝날 때까지 기다리지 않는다.
		msg, err := c.consumer.ReadMessage(500 * time.Millisecond)
		if err != nil {
			if ke, ok := err.(kafka.Error); ok && ke.Code() == kafka.ErrTimedOut {
				continue
			}
			slog.Error("Kafka 읽기 실패", "error", err)
			continue
		}

		c.metrics.Received.Add(1)
		c.process(ctx, msg)

		if _, err := c.consumer.CommitMessage(msg); err != nil {
			slog.Error("오프셋 커밋 실패", "error", err)
		}
	}
}

func (c *Consumer) process(ctx context.Context, msg *kafka.Message) {
	envelope, err := Decode(msg.Value)
	if err != nil {
		c.metrics.Rejected.Add(1)
		slog.Warn("봉투 디코드 실패 — 폐기", "topic", *msg.TopicPartition.Topic, "error", err)
		return
	}
	if !IsSupportedVersion(envelope) {
		c.metrics.Rejected.Add(1)
		slog.Warn("상위 버전 이벤트 — 처리하지 않음",
			"eventId", envelope.GetMeta().GetEventId(),
			"version", envelope.GetMeta().GetVersion(), "supported", SchemaVersion)
		return
	}

	if err := c.handler.Handle(ctx, envelope); err != nil {
		// 재시도하지 않는다. 팬아웃은 유일 인덱스 덕에 멱등하므로 다음 이벤트나 백필에서
		// 자연히 수습되고, 무한 재처리로 파티션을 막는 쪽이 더 나쁘다.
		c.metrics.Failed.Add(1)
		slog.Error("이벤트 처리 실패", "eventId", envelope.GetMeta().GetEventId(),
			"topic", *msg.TopicPartition.Topic, "error", err)
		return
	}
	c.metrics.Processed.Add(1)
}

func (c *Consumer) Close() error { return c.consumer.Close() }

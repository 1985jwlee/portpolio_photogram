package main

// Kafka 컨슈머 / 프로듀서 / 워커풀.
//
// 실패 정책: 처리 → 안 되면 기록 → 오프셋 커밋. 커밋을 미루면 같은 독약 메시지를 영원히
// 재처리하고 파티션이 전진하지 않아, 한 건을 살리려다 컨슈머 그룹 전체가 갇힌다.

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/confluentinc/confluent-kafka-go/v2/kafka"
	pb "github.com/photogram/contracts/gen/go/photogram/v1"
)

// ------------------------------------------------------------------- 워커풀

type WorkerPool struct {
	queue   chan Job
	handler func(context.Context, Job)
	wg      sync.WaitGroup
	metrics *Metrics
}

func NewWorkerPool(queueSize int, handler func(context.Context, Job), metrics *Metrics) *WorkerPool {
	return &WorkerPool{queue: make(chan Job, queueSize), handler: handler, metrics: metrics}
}

func (p *WorkerPool) Start(ctx context.Context, workers int) {
	for i := 0; i < workers; i++ {
		p.wg.Add(1)
		go func() {
			defer p.wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case job, ok := <-p.queue:
					if !ok {
						return
					}
					p.metrics.QueueDepth.Add(-1)
					p.handler(ctx, job)
				}
			}
		}()
	}
	slog.Info("워커풀 시작", "workers", workers, "queueSize", cap(p.queue))
}

// DispatchBlocking 은 큐가 찼을 때 블로킹한다.
//
// 의도적인 백프레셔다. 큐가 무한이면 느린 다운스트림이 곧바로 메모리 증가가 되어 OOM 으로
// 죽고, 비블로킹 드롭이면 작업이 아무 기록 없이 사라진다. 블로킹하면 컨슈머가 멈추고
// 오프셋 커밋이 밀려 브로커측 lag 으로 관측된다.
func (p *WorkerPool) DispatchBlocking(ctx context.Context, job Job) error {
	select {
	case p.queue <- job:
		p.metrics.QueueDepth.Add(1)
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Stop 은 큐를 닫고 진행 중 작업을 기다린다. 즉시 취소하면 오브젝트 스토리지에 쓰는 중이던
// 작업이 부분 오브젝트를 남긴다.
func (p *WorkerPool) Stop() {
	close(p.queue)
	p.wg.Wait()
}

// ------------------------------------------------------------------ 컨슈머

type Consumer struct {
	cfg      *Config
	consumer *kafka.Consumer
	pool     *WorkerPool
	metrics  *Metrics
}

func NewConsumer(cfg *Config, pool *WorkerPool, metrics *Metrics) (*Consumer, error) {
	c, err := kafka.NewConsumer(&kafka.ConfigMap{
		"bootstrap.servers":  cfg.KafkaBrokers,
		"group.id":           cfg.ConsumerGroup,
		"auto.offset.reset":  "earliest",
		"enable.auto.commit": false,
		"session.timeout.ms": 30000,
	})
	if err != nil {
		return nil, err
	}
	return &Consumer{cfg: cfg, consumer: c, pool: pool, metrics: metrics}, nil
}

func (c *Consumer) Run(ctx context.Context) error {
	topic := c.cfg.Topic(TopicMediaUploaded)
	if err := c.consumer.SubscribeTopics([]string{topic}, nil); err != nil {
		return err
	}
	slog.Info("컨슈머 구독", "topic", topic, "group", c.cfg.ConsumerGroup)

	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}

		// 짧은 폴링 타임아웃 — 종료 신호를 브로커 폴링이 끝날 때까지 기다리지 않기 위해서다.
		msg, err := c.consumer.ReadMessage(500 * time.Millisecond)
		if err != nil {
			var kerr kafka.Error
			if ok := asKafkaError(err, &kerr); ok && kerr.Code() == kafka.ErrTimedOut {
				continue
			}
			slog.Error("Kafka 읽기 실패", "error", err)
			continue
		}

		c.metrics.Received.Add(1)
		if err := c.dispatch(ctx, msg); err != nil {
			if ctx.Err() != nil {
				// 종료 중이다. 오프셋을 커밋하지 않아 이 메시지는 재시작 후 재처리된다.
				return nil
			}
		}

		if _, err := c.consumer.CommitMessage(msg); err != nil {
			slog.Error("오프셋 커밋 실패", "error", err)
		}
	}
}

func (c *Consumer) dispatch(ctx context.Context, msg *kafka.Message) error {
	envelope, err := Decode(msg.Value)
	if err != nil {
		c.metrics.Rejected.Add(1)
		slog.Warn("봉투 디코드 실패 — 폐기", "error", err)
		return nil
	}
	if !IsSupportedVersion(envelope) {
		c.metrics.Rejected.Add(1)
		slog.Warn("상위 버전 이벤트 — 처리하지 않음",
			"eventId", envelope.GetMeta().GetEventId(),
			"version", envelope.GetMeta().GetVersion(), "supported", SchemaVersion)
		return nil
	}

	payload := envelope.GetMediaUploaded()
	if payload == nil {
		// oneof 가 기대와 다르다 = 토픽에 잘못된 타입이 흘러온 것이다. 계약 위반이므로
		// 재시도해도 같다.
		c.metrics.Rejected.Add(1)
		slog.Warn("media_uploaded 페이로드가 아니다 — 폐기", "eventId", envelope.GetMeta().GetEventId())
		return nil
	}

	return c.pool.DispatchBlocking(ctx, Job{Envelope: envelope, Payload: payload})
}

func (c *Consumer) Close() error { return c.consumer.Close() }

func asKafkaError(err error, target *kafka.Error) bool {
	ke, ok := err.(kafka.Error)
	if ok {
		*target = ke
	}
	return ok
}

// ----------------------------------------------------------------- 프로듀서

type Producer struct {
	cfg      *Config
	producer *kafka.Producer
	metrics  *Metrics
}

func NewProducer(cfg *Config, metrics *Metrics) (*Producer, error) {
	p, err := kafka.NewProducer(&kafka.ConfigMap{
		"bootstrap.servers": cfg.KafkaBrokers,
		"acks":              "all",
		// 브로커측 재시도 중복 제거. 없으면 네트워크 재시도가 그대로 중복 메시지가 된다.
		"enable.idempotence": true,
		"linger.ms":          5,
		// 계약값(contracts/topics.json .compression). kafkajs 가 플러그인 없이 푸는 코덱이
		// gzip 뿐이라, snappy 로 두면 api 컨슈머가 크래시한다.
		"compression.type": "gzip",
	})
	if err != nil {
		return nil, err
	}

	// 배달 보고 채널을 비워주지 않으면 프로듀서가 결국 막힌다.
	go func() {
		for e := range p.Events() {
			if m, ok := e.(*kafka.Message); ok && m.TopicPartition.Error != nil {
				metrics.PublishFailed.Add(1)
				slog.Error("비동기 배달 실패", "topic", *m.TopicPartition.Topic, "error", m.TopicPartition.Error)
			}
		}
	}()

	return &Producer{cfg: cfg, producer: p, metrics: metrics}, nil
}

func (p *Producer) Publish(ctx context.Context, topic, key string, envelope *pb.EventEnvelope) error {
	body, err := Encode(envelope)
	if err != nil {
		return fmt.Errorf("인코드 실패: %w", err)
	}

	deliveries := make(chan kafka.Event, 1)
	if err := p.producer.Produce(&kafka.Message{
		TopicPartition: kafka.TopicPartition{Topic: &topic, Partition: kafka.PartitionAny},
		Key:            []byte(key),
		Value:          body,
		Headers: []kafka.Header{
			// 헤더에 중복 기재한다. 컨슈머가 디코드 전에 필터링할 수 있고, DLQ 에 쌓인
			// 메시지를 디코드 없이 분류할 수 있다.
			{Key: "event-id", Value: []byte(envelope.GetMeta().GetEventId())},
			{Key: "trace-id", Value: []byte(envelope.GetMeta().GetTraceId())},
		},
	}, deliveries); err != nil {
		return err
	}

	select {
	case ev := <-deliveries:
		m := ev.(*kafka.Message)
		if m.TopicPartition.Error != nil {
			p.metrics.PublishFailed.Add(1)
			return m.TopicPartition.Error
		}
		p.metrics.Published.Add(1)
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(10 * time.Second):
		return fmt.Errorf("배달 보고 타임아웃 (topic=%s)", topic)
	}
}

// Close 는 버퍼를 비운 뒤 종료한다. flush 없이 닫으면 전송 버퍼에 남은 메시지가 버려진다.
func (p *Producer) Close() {
	if remaining := p.producer.Flush(10_000); remaining > 0 {
		slog.Warn("미전송 메시지를 남기고 종료", "count", remaining)
	}
	p.producer.Close()
}

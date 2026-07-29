package main

// contracts/topics.json 미러. scripts/verify-contracts.sh 가 드리프트를 CI 에서 잡는다.
// 호출부에 토픽 문자열을 직접 적지 않는다 — 접미사를 손으로 붙이는 순간 한 서비스가
// 두 환경에 걸치게 된다.

const (
	TopicPostDeleted     = "photogram.post.deleted"
	TopicMediaUploaded   = "photogram.media.uploaded"
	TopicMediaProcessed  = "photogram.media.processed"
	TopicImagingComplete = "photogram.imaging.completed"

	// 아래 넷은 이 서비스가 다루지 않지만 계약 검증 대상이라 함께 선언한다.
	// 미러가 부분집합이면 검증 스크립트가 통과해버려 드리프트를 놓친다.
	TopicPostCreated           = "photogram.post.created"
	TopicSocialFollowed        = "photogram.social.followed"
	TopicSocialUnfollowed      = "photogram.social.unfollowed"
	TopicEngagementLiked       = "photogram.engagement.liked"
	TopicEngagementCommented   = "photogram.engagement.commented"
	TopicNotificationRequested = "photogram.notification.requested"
	TopicPoiResolved           = "photogram.poi.resolved"
)

const (
	envSuffixProduction  = ""
	envSuffixDevelopment = ".dev"
)

// ResolveTopic 은 환경 접미사를 붙인다. 발행·구독은 반드시 이쪽을 경유한다.
func ResolveTopic(base, appEnv string) string {
	if appEnv == "production" {
		return base + envSuffixProduction
	}
	return base + envSuffixDevelopment
}

// StripSuffix 는 접미사를 떼어 다중 토픽 컨슈머가 base 이름으로 분기할 수 있게 한다.
func StripSuffix(topic string) string {
	if len(topic) > len(envSuffixDevelopment) &&
		topic[len(topic)-len(envSuffixDevelopment):] == envSuffixDevelopment {
		return topic[:len(topic)-len(envSuffixDevelopment)]
	}
	return topic
}

"""contracts/topics.json 미러.

scripts/verify-contracts.sh 가 드리프트를 CI 에서 잡는다. 호출부에 토픽 문자열을 직접
적지 않는다 — 접미사를 손으로 붙이면 한 서비스가 두 환경에 걸친다.
"""

from __future__ import annotations

from typing import Final

TOPIC_POST_CREATED: Final = "photogram.post.created"
TOPIC_POST_DELETED: Final = "photogram.post.deleted"
TOPIC_MEDIA_UPLOADED: Final = "photogram.media.uploaded"
TOPIC_MEDIA_PROCESSED: Final = "photogram.media.processed"
TOPIC_IMAGING_COMPLETED: Final = "photogram.imaging.completed"
TOPIC_SOCIAL_FOLLOWED: Final = "photogram.social.followed"
TOPIC_SOCIAL_UNFOLLOWED: Final = "photogram.social.unfollowed"
TOPIC_ENGAGEMENT_LIKED: Final = "photogram.engagement.liked"
TOPIC_ENGAGEMENT_COMMENTED: Final = "photogram.engagement.commented"
TOPIC_NOTIFICATION_REQUESTED: Final = "photogram.notification.requested"
TOPIC_POI_RESOLVED: Final = "photogram.poi.resolved"

#: 이 서비스가 구독하는 토픽. 미디어 파생본이 준비된 뒤에 필터를 적용한다 —
#: 원본에 바로 적용하면 파생본마다 다시 필터를 걸어야 한다.
SUBSCRIPTIONS: Final = (TOPIC_MEDIA_PROCESSED,)

#: 봉투 스키마 버전. 파괴적 변경 시에만 올린다.
SCHEMA_VERSION: Final = 1

_DEV_SUFFIX: Final = ".dev"


def strip_suffix(topic: str) -> str:
    """환경 접미사를 떼어 다중 토픽 컨슈머가 base 이름으로 분기할 수 있게 한다."""
    return topic[: -len(_DEV_SUFFIX)] if topic.endswith(_DEV_SUFFIX) else topic

"""contracts/topics.json 미러.

scripts/verify-contracts.sh 가 드리프트를 CI 에서 잡는다.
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

#: 게시물의 location 필드를 보고 POI 를 해석한다.
SUBSCRIPTIONS: Final = (TOPIC_POST_CREATED,)

SCHEMA_VERSION: Final = 1

_DEV_SUFFIX: Final = ".dev"


def strip_suffix(topic: str) -> str:
    return topic[: -len(_DEV_SUFFIX)] if topic.endswith(_DEV_SUFFIX) else topic

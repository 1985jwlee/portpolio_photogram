-- 서비스별 스키마.
--
-- 각 서비스가 자기 스키마를 단독 소유한다. 이것이 서비스 경계이며, 남의 스키마를 읽는
-- 코드는 리뷰에서 거부된다 — 스키마 변경이 곧 다른 서비스의 장애가 되기 때문이다.
--
-- 스키마 간 FK 도 없다. FK 를 걸면 배포·마이그레이션 순서가 서비스 간에 묶인다.
-- 정합성은 이벤트 흐름으로 맞춘다.

CREATE SCHEMA IF NOT EXISTS core;    -- api
CREATE SCHEMA IF NOT EXISTS media;   -- media-service
CREATE SCHEMA IF NOT EXISTS feed;    -- feed-service
CREATE SCHEMA IF NOT EXISTS notify;  -- notification-service
CREATE SCHEMA IF NOT EXISTS ops;     -- ops-console
CREATE SCHEMA IF NOT EXISTS imaging; -- imaging-service

-- 각 서비스는 자기 스키마에만 쓸 수 있는 롤을 쓰는 것이 이상적이다. 개발 편의를 위해
-- 여기서는 단일 사용자를 쓰고, 운영에서는 서비스별 롤로 분리한다.
COMMENT ON SCHEMA core IS 'api 소유 — 사용자·게시물·팔로우·댓글·아웃박스';
COMMENT ON SCHEMA media IS 'media-service 소유 — 원본 자산·파생본';
COMMENT ON SCHEMA feed IS 'feed-service 소유 — 팔로우 그래프 프로젝션·타임라인';
COMMENT ON SCHEMA notify IS 'notification-service 소유 — 알림·중복제거';
COMMENT ON SCHEMA ops IS 'ops-console 소유 — 신고·제재·감사';
COMMENT ON SCHEMA imaging IS 'imaging-service 소유 — 필터 적용 이력';

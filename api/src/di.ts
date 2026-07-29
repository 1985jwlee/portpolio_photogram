// DI 컨테이너 (tsyringe).
//
// 등록 순서: 인프라 → 메시징 → 서비스 → 컨트롤러. 생성자가 필요한 것을 항상 해석할 수 있게 한다.
//
// 핵심 규칙 — 한 클래스가 여러 인터페이스 토큰을 만족할 때는 **한 번만 registerSingleton 하고
// 나머지는 useToken 으로 alias** 한다. 두 번째 토큰에 useClass 를 쓰면 인스턴스가 하나 더
// 생긴다. WebSocketService 로 치면 연결 레지스트리가 빈 두 번째 인스턴스가 생기고, 메시지가
// 전달되지 않는데 에러도 로그도 없다.

import 'reflect-metadata'
import { container } from 'tsyringe'

import { PostgresConnect, UserRepository, FollowRepository, PostRepository, PostMediaRepository, LikeRepository, CommentRepository, OutboxRepository, ProcessedEventRepository } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { EventCodec } from '@/coremodules/messagequeue/event.codec.ts'
import { KafkaProducerHelper } from '@/coremodules/messagequeue/kafka.producer.coremodule.ts'
import { KafkaConsumerHelper } from '@/coremodules/messagequeue/kafka.consumer.coremodule.ts'
import { OutboxRelay } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'

import { AuthService } from '@/modules/auth/auth.service.ts'
import { AccountService } from '@/modules/auth/account.service.ts'
import { MFAService } from '@/modules/auth/mfa.service.ts'
import { AuthController } from '@/modules/auth/auth.controller.ts'
import { PostCommandService } from '@/modules/post/post.command.service.ts'
import { PostQueryService } from '@/modules/post/post.query.service.ts'
import { PostController } from '@/modules/post/post.controller.ts'
import { UserService } from '@/modules/user/user.service.ts'
import { UserController } from '@/modules/user/user.controller.ts'
import { CommentService } from '@/modules/comment/comment.service.ts'
import { CommentController } from '@/modules/comment/comment.controller.ts'
import { FeedService } from '@/modules/feed/feed.service.ts'
import { FeedController } from '@/modules/feed/feed.controller.ts'
import { WebSocketService } from '@/modules/websocket/websocket.service.ts'
import { WebSocketController } from '@/modules/websocket/websocket.controller.ts'
import { RealtimeBridge } from '@/modules/websocket/realtime.bridge.ts'

/** 인터페이스 토큰. 소비자는 구체 클래스가 아니라 이쪽에 의존한다. */
export const TOKENS = {
    IWebSocketService: Symbol.for('IWebSocketService'),
    IWebSocketBroadcaster: Symbol.for('IWebSocketBroadcaster'),
    IAuthService: Symbol.for('IAuthService'),
    IAccountService: Symbol.for('IAccountService'),
    IMFAService: Symbol.for('IMFAService'),
    IPostCommandService: Symbol.for('IPostCommandService'),
    IPostQueryService: Symbol.for('IPostQueryService'),
    IUserService: Symbol.for('IUserService'),
} as const

export function configureContainer(): void {
    // ---------------------------------------------------------------- 인프라
    container.registerSingleton(PostgresConnect)
    container.registerSingleton(RedisCacheManager)
    container.registerSingleton(IdGenerator)

    // ------------------------------------------------------------ 레포지토리
    container.registerSingleton(UserRepository)
    container.registerSingleton(FollowRepository)
    container.registerSingleton(PostRepository)
    container.registerSingleton(PostMediaRepository)
    container.registerSingleton(LikeRepository)
    container.registerSingleton(CommentRepository)
    container.registerSingleton(OutboxRepository)
    container.registerSingleton(ProcessedEventRepository)

    // ---------------------------------------------------------------- 메시징
    container.registerSingleton(EventCodec)
    container.registerSingleton(KafkaProducerHelper)
    container.registerSingleton(KafkaConsumerHelper)
    container.registerSingleton(OutboxRelay)

    // ------------------------------------------------------------------ 보안
    container.registerSingleton(AuthGuard)

    // ---------------------------------------------------------------- 서비스
    container.registerSingleton(MFAService)
    container.register(TOKENS.IMFAService, { useToken: MFAService })

    container.registerSingleton(AuthService)
    container.register(TOKENS.IAuthService, { useToken: AuthService })

    container.registerSingleton(AccountService)
    container.register(TOKENS.IAccountService, { useToken: AccountService })

    container.registerSingleton(PostCommandService)
    container.register(TOKENS.IPostCommandService, { useToken: PostCommandService })

    container.registerSingleton(PostQueryService)
    container.register(TOKENS.IPostQueryService, { useToken: PostQueryService })

    container.registerSingleton(UserService)
    container.register(TOKENS.IUserService, { useToken: UserService })

    container.registerSingleton(CommentService)
    container.registerSingleton(FeedService)

    // WebSocketService 는 두 인터페이스를 구현한다. 반드시 alias 로 같은 인스턴스에 건다.
    container.registerSingleton(WebSocketService)
    container.register(TOKENS.IWebSocketService, { useToken: WebSocketService })
    container.register(TOKENS.IWebSocketBroadcaster, { useToken: WebSocketService })

    container.registerSingleton(RealtimeBridge)

    // -------------------------------------------------------------- 컨트롤러
    container.registerSingleton(AuthController)
    container.registerSingleton(UserController)
    container.registerSingleton(PostController)
    container.registerSingleton(CommentController)
    container.registerSingleton(FeedController)
    container.registerSingleton(WebSocketController)
}

export { container }

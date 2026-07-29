// 미디어 업로드.
//
// 바이트는 api 를 거치지 않는다. presigned URL 로 클라이언트가 오브젝트 스토리지에 직접
// 올리고, api 는 발급과 완료 통지만 처리한다. API 가 이미지를 중계하면 업로드 대역폭이
// 곧바로 API 인스턴스의 병목이 되고, 큰 파일 하나가 다른 요청의 응답을 늦춘다.
//
// 흐름:
//   1. prepareUpload  → mediaId + presigned PUT URL 발급, Redis 에 소유자 기록
//   2. (클라이언트가 스토리지에 직접 PUT)
//   3. completeUpload → media.uploaded 이벤트 발행 → media-service 가 파생본 생성
//   4. media.processed 수신 → post_media_data.markReady (index.ts 컨슈머)

import { singleton, inject } from 'tsyringe'
import { env } from '@/configs/configs.ts'
import { TOPICS } from '@/configs/kafka.topics.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { PostgresConnect, OutboxRepository } from '@/coremodules/database/postgres.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { EventCodec } from '@/coremodules/messagequeue/event.codec.ts'
import { toOutboxPayload } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'
import { consoleLogError } from '@/coremodules/helper.coremodule.ts'

/** 허용 MIME → 확장자. 화이트리스트로 둔다 — 확장자를 클라이언트가 정하게 두면 그것이 곧 경로다. */
const ALLOWED_MIME: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
}

export interface PreparedUpload {
    mediaId: string
    uploadUrl: string
    objectKey: string
    expiresIn: number
}

export interface IMediaService {
    prepareUpload(ownerId: string, mimeType: string, bytes: number): Promise<ApiResult<PreparedUpload>>
    completeUpload(ownerId: string, mediaId: string, filterPreset: string | undefined, traceId: string): Promise<ApiResult<{ mediaId: string }>>
}

@singleton()
export class MediaService implements IMediaService {
    /** 서버측 작업용(내부 주소). */
    private readonly s3: Bun.S3Client
    /** presign 전용(클라이언트가 닿는 공개 주소). 서명이 호스트에 묶이므로 분리한다. */
    private readonly s3Public: Bun.S3Client

    constructor(
        @inject(PostgresConnect) private readonly conn: PostgresConnect,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(OutboxRepository) private readonly outbox: OutboxRepository,
        @inject(IdGenerator) private readonly idgen: IdGenerator,
        @inject(EventCodec) private readonly codec: EventCodec,
    ) {
        const credentials = {
            accessKeyId: env.storage.accessKey,
            secretAccessKey: env.storage.secretKey,
            bucket: env.storage.bucket,
            region: env.storage.region,
        }
        this.s3 = new Bun.S3Client({ ...credentials, endpoint: env.storage.endpoint })
        this.s3Public = new Bun.S3Client({ ...credentials, endpoint: env.storage.publicEndpoint })
    }

    async prepareUpload(ownerId: string, mimeType: string, bytes: number): Promise<ApiResult<PreparedUpload>> {
        const ext = ALLOWED_MIME[mimeType]
        if (!ext) return { code: ResponseCodes.INVALID_REQUEST_DATA }
        if (bytes <= 0 || bytes > env.limits.maxUploadBytes) return { code: ResponseCodes.PAYLOAD_TOO_LARGE }

        const mediaId = this.idgen.next()
        // 소유자를 키에 넣는다. 오브젝트만 보고도 주인을 알 수 있어야 유출·오배치를 추적할 수 있다.
        const objectKey = `originals/${ownerId}/${mediaId}.${ext}`

        try {
            const uploadUrl = this.s3Public.presign(objectKey, {
                method: 'PUT',
                expiresIn: env.storage.presignTtlSeconds,
                type: mimeType,
            })

            // 발급 사실을 남긴다. 이것 없이는 게시물 작성 시 mediaId 의 주인을 알 수 없어,
            // 남이 발급받은 id 를 자기 글에 붙일 수 있다.
            await this.cache.setPendingMedia(mediaId, { ownerId, objectKey, mimeType })

            return {
                code: ResponseCodes.SUCCESS,
                data: { mediaId, uploadUrl, objectKey, expiresIn: env.storage.presignTtlSeconds },
            }
        } catch (e) {
            consoleLogError('MediaService.prepareUpload', e)
            return { code: ResponseCodes.STORAGE_ERROR }
        }
    }

    /**
     * 업로드 완료 통지.
     *
     * 대기 기록을 소비(GETDEL)하지 않고 읽기만 한다 — 게시물 작성이 같은 기록으로 소유자를
     * 확인해야 하기 때문이다. 통지가 두 번 와도 media-service 가 event_id 로 중복을 걸러낸다.
     */
    async completeUpload(
        ownerId: string, mediaId: string, filterPreset: string | undefined, traceId: string,
    ): Promise<ApiResult<{ mediaId: string }>> {
        const pending = await this.cache.readPendingMedia(mediaId)
        if (!pending) return { code: ResponseCodes.NOT_FOUND }
        // 남의 업로드에 완료를 대신 통지하지 못하게 한다.
        if (pending.ownerId !== ownerId) return { code: ResponseCodes.FORBIDDEN }

        const envelope = this.codec.build('MEDIA_UPLOADED', {
            mediaId,
            ownerId,
            originalObjectKey: pending.objectKey,
            mimeType: pending.mimeType,
            bytes: 0n,
            filterPreset: filterPresetToEnum(filterPreset),
        }, traceId)

        // 아웃박스로 넣는다. 여기서 곧바로 발행하면 브로커 장애 시 업로드가 소리 없이 사라진다.
        try {
            await this.conn.transaction(async (tx) => {
                await this.outbox.append(tx, {
                    id: this.idgen.next(),
                    topic: TOPICS.MEDIA_UPLOADED,
                    partitionKey: mediaId,
                    payload: toOutboxPayload(envelope),
                })
            })
        } catch (e) {
            consoleLogError('MediaService.completeUpload', e)
            return { code: ResponseCodes.MESSAGE_PUBLISH_FAILED }
        }

        return { code: ResponseCodes.SUCCESS, data: { mediaId } }
    }
}

/** contracts 의 FilterPreset enum 값. 이름을 모르면 NONE 으로 둔다 — 필터 하나 때문에 업로드가 막히면 안 된다. */
function filterPresetToEnum(name: string | undefined): number {
    const table: Record<string, number> = {
        NONE: 0, CLARENDON: 1, GINGHAM: 2, MOON: 3, LARK: 4, REYES: 5, JUNO: 6,
    }
    return table[(name ?? 'NONE').toUpperCase()] ?? 0
}

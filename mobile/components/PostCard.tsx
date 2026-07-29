// 게시물 카드 (모바일).
//
// 웹의 Present300PostCard 와 같은 역할이다. props 만 받고 데이터를 직접 가져오지 않는다.

import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { pickVariant, type PostView } from '@photogram/client-core'

interface Props {
    post: PostView
    actionError: string | null
    onToggleLike: (postId: string, currentlyLiked: boolean) => void
    onOpenComments: (postId: string) => void
    onOpenProfile: (username: string) => void
}

export function PostCard({ post, actionError, onToggleLike, onOpenComments, onOpenProfile }: Props) {
    // 기기 폭에 맞춘다. 고정 폭을 쓰면 태블릿과 소형 기기에서 각각 다르게 깨진다.
    const { width } = useWindowDimensions()

    const cover = post.media[0]
    const variant = cover ? pickVariant(cover, 'MEDIUM') : null
    const processing = post.status === 'PENDING_MEDIA' || variant === null

    return (
        <View style={styles.card}>
            <Pressable style={styles.header} onPress={() => onOpenProfile(post.author.username)}>
                <Text style={styles.username}>{post.author.username}</Text>
            </Pressable>

            {processing ? (
                <View style={[styles.placeholder, { width, height: width }]}>
                    <Text style={styles.muted}>이미지를 준비하고 있습니다…</Text>
                </View>
            ) : (
                <Image
                    source={{ uri: variant.url }}
                    style={{ width, height: width }}
                    // 원본 비율이 정사각형이 아닐 수 있다. cover 로 잘라야 목록 리듬이 유지된다.
                    resizeMode="cover"
                    accessibilityLabel={post.caption ?? `${post.author.displayName}의 게시물`}
                />
            )}

            <View style={styles.actions}>
                <Pressable
                    onPress={() => onToggleLike(post.id, post.likedByMe)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: post.likedByMe }}
                    accessibilityLabel={post.likedByMe ? '좋아요 취소' : '좋아요'}
                    // 터치 영역을 넓힌다. 아이콘 크기 그대로 두면 손가락으로 맞히기 어렵다.
                    hitSlop={12}
                >
                    <Text style={[styles.icon, post.likedByMe && styles.iconOn]}>♥</Text>
                </Pressable>
                <Pressable onPress={() => onOpenComments(post.id)} hitSlop={12} accessibilityLabel="댓글 보기">
                    <Text style={styles.icon}>💬</Text>
                </Pressable>
            </View>

            {actionError !== null && <Text style={styles.error}>{actionError}</Text>}

            <View style={styles.meta}>
                <Text style={styles.counts}>좋아요 {post.likeCount.toLocaleString('ko-KR')}개</Text>
                {post.caption !== null && (
                    <Text style={styles.caption}>
                        <Text style={styles.username}>{post.author.username}</Text> {post.caption}
                    </Text>
                )}
            </View>
        </View>
    )
}

const styles = StyleSheet.create({
    card: { paddingBottom: 16 },
    header: { paddingHorizontal: 12, paddingVertical: 10 },
    username: { fontWeight: '600' },
    placeholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#efefef' },
    muted: { color: '#8e8e8e' },
    actions: { flexDirection: 'row', gap: 16, paddingHorizontal: 12, paddingTop: 10 },
    icon: { fontSize: 22 },
    iconOn: { color: '#ed4956' },
    error: { paddingHorizontal: 12, paddingTop: 8, color: '#ed4956' },
    meta: { paddingHorizontal: 12, paddingTop: 8, gap: 4 },
    counts: { fontWeight: '600' },
    caption: { lineHeight: 20 },
})

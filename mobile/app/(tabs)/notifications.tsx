// 알림 탭.

import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import type { NotificationView } from '@photogram/client-core'
import { useNotifications } from '@/hooks/useNotifications'

const VERB: Record<NotificationView['kind'], string> = {
    FOLLOW: '님이 회원님을 팔로우하기 시작했습니다.',
    FOLLOW_REQUEST: '님이 팔로우를 요청했습니다.',
    LIKE: '님이 회원님의 게시물을 좋아합니다.',
    COMMENT: '님이 댓글을 남겼습니다.',
    COMMENT_REPLY: '님이 답글을 남겼습니다.',
    MENTION: '님이 회원님을 언급했습니다.',
}

export default function NotificationsTab() {
    const router = useRouter()
    const {
        items, loading, error, emptyMessage, refreshing, loadingMore,
        loadMore, refresh, markAllRead,
    } = useNotifications()

    if (loading && items.length === 0) {
        return <View style={styles.center}><ActivityIndicator /></View>
    }
    if (error !== null && items.length === 0) {
        return <View style={styles.center}><Text style={styles.error}>{error}</Text></View>
    }
    if (emptyMessage !== null && items.length === 0) {
        return <View style={styles.center}><Text style={styles.muted}>{emptyMessage}</Text></View>
    }

    return (
        <FlatList
            data={items}
            keyExtractor={(item) => item.id}
            ListHeaderComponent={
                <Pressable style={styles.markAll} onPress={markAllRead}>
                    <Text style={styles.link}>모두 읽음</Text>
                </Pressable>
            }
            renderItem={({ item }) => (
                <Pressable
                    style={[styles.row, !item.isRead && styles.unread]}
                    onPress={() => router.push(item.postId ? `/post/${item.postId}` : `/profile/${item.actorId}`)}
                >
                    <Text style={styles.text}>
                        <Text style={styles.bold}>{item.preview || '알 수 없는 사용자'}</Text>
                        {item.aggregateCount > 1 && ` 외 ${item.aggregateCount - 1}명`}
                        {VERB[item.kind]}
                    </Text>
                </Pressable>
            )}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
            onEndReached={loadMore}
            onEndReachedThreshold={0.5}
            ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.footer} /> : null}
        />
    )
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    muted: { color: '#8e8e8e', textAlign: 'center' },
    error: { color: '#ed4956', textAlign: 'center' },
    markAll: { alignItems: 'flex-end', padding: 12 },
    link: { color: '#0095f6' },
    row: { padding: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#dbdbdb' },
    // 미읽음은 배경으로 구분한다. 굵기만 바꾸면 나란히 놓였을 때 잘 안 보인다.
    unread: { backgroundColor: 'rgba(0, 149, 246, 0.08)' },
    text: { lineHeight: 20 },
    bold: { fontWeight: '600' },
    footer: { paddingVertical: 16 },
})

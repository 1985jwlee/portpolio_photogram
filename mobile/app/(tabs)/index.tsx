// 홈 피드.

import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useFeed } from '@/hooks/useFeed'
import { usePostActions } from '@/hooks/usePostActions'
import { PostCard } from '@/components/PostCard'

export default function FeedTab() {
    const router = useRouter()
    const { posts, loading, error, emptyMessage, loadingMore, refreshing, loadMore, refresh } = useFeed()
    const { toggleLike, errorOf } = usePostActions()

    if (loading && posts.length === 0) {
        return <View style={styles.center}><ActivityIndicator /></View>
    }

    if (error !== null && posts.length === 0) {
        return <View style={styles.center}><Text style={styles.error}>{error}</Text></View>
    }

    if (emptyMessage !== null && posts.length === 0) {
        return <View style={styles.center}><Text style={styles.muted}>{emptyMessage}</Text></View>
    }

    return (
        <FlatList
            data={posts}
            keyExtractor={(post) => post.id}
            renderItem={({ item }) => (
                <PostCard
                    post={item}
                    actionError={errorOf(item.id)}
                    onToggleLike={toggleLike}
                    onOpenComments={(postId) => router.push(`/post/${postId}`)}
                    onOpenProfile={(username) => router.push(`/profile/${username}`)}
                />
            )}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
            onEndReached={loadMore}
            // 화면 절반 남았을 때 다음 페이지를 부른다. 0 으로 두면 바닥에 닿은 뒤에야
            // 요청이 나가 로딩이 그대로 보인다.
            onEndReachedThreshold={0.5}
            ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.footer} /> : null}
        />
    )
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    muted: { color: '#8e8e8e', textAlign: 'center' },
    error: { color: '#ed4956', textAlign: 'center' },
    footer: { paddingVertical: 16 },
})

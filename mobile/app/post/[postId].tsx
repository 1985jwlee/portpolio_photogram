// 게시물 상세.

import { useState } from 'react'
import {
    ActivityIndicator, FlatList, KeyboardAvoidingView, Platform,
    Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { usePostDetail } from '@/hooks/usePostDetail'
import { usePostActions } from '@/hooks/usePostActions'
import { PostCard } from '@/components/PostCard'

const MAX_COMMENT = 500

export default function PostDetailRoute() {
    const router = useRouter()
    const { postId } = useLocalSearchParams<{ postId: string }>()
    const { post, comments, loading, error, emptyMessage, restricted, submitComment, submitting, submitError } =
        usePostDetail(postId)
    const { toggleLike, errorOf } = usePostActions()
    const [draft, setDraft] = useState('')

    if (loading) return <View style={styles.center}><ActivityIndicator /></View>

    // 비공개는 오류가 아니다. "없음" 으로 보여주면 링크가 깨졌다고 오해한다.
    if (restricted) {
        return (
            <View style={styles.center}>
                <Text style={styles.muted}>비공개 계정의 게시물입니다. 팔로우 승인 후 볼 수 있습니다.</Text>
            </View>
        )
    }

    if (error !== null || !post) {
        return <View style={styles.center}><Text style={styles.error}>{error ?? '게시물을 찾을 수 없습니다.'}</Text></View>
    }

    const send = () => {
        submitComment(draft)
        // 낙관적으로 비운다. 실패는 submitError 로 알린다.
        setDraft('')
    }

    return (
        <KeyboardAvoidingView
            style={styles.screen}
            // iOS 는 키보드가 뷰를 밀어야 입력창이 가려지지 않는다. 안드로이드는 시스템이 처리한다.
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
            <FlatList
                data={comments}
                keyExtractor={(comment) => comment.id}
                ListHeaderComponent={
                    <PostCard
                        post={post}
                        actionError={errorOf(post.id)}
                        onToggleLike={toggleLike}
                        onOpenComments={() => undefined}
                        onOpenProfile={(username) => router.push(`/profile/${username}`)}
                    />
                }
                ListEmptyComponent={
                    emptyMessage !== null
                        ? <Text style={[styles.muted, styles.padded]}>{emptyMessage}</Text>
                        : null
                }
                renderItem={({ item }) => (
                    <View style={styles.comment}>
                        <Text>
                            <Text style={styles.bold}>{item.author.username}</Text> {item.body}
                        </Text>
                    </View>
                )}
            />

            {submitError !== null && <Text style={[styles.error, styles.padded]}>{submitError}</Text>}

            <View style={styles.form}>
                <TextInput
                    style={styles.input}
                    placeholder="댓글 달기…"
                    value={draft}
                    onChangeText={setDraft}
                    maxLength={MAX_COMMENT}
                />
                <Pressable onPress={send} disabled={submitting || draft.trim().length === 0}>
                    <Text style={draft.trim().length === 0 ? styles.linkDisabled : styles.link}>게시</Text>
                </Pressable>
            </View>
        </KeyboardAvoidingView>
    )
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    padded: { paddingHorizontal: 16, paddingVertical: 8 },
    muted: { color: '#8e8e8e', textAlign: 'center' },
    error: { color: '#ed4956' },
    comment: { paddingHorizontal: 16, paddingVertical: 6 },
    bold: { fontWeight: '600' },
    form: {
        flexDirection: 'row', alignItems: 'center', gap: 12,
        padding: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#dbdbdb',
    },
    input: { flex: 1, borderWidth: 1, borderColor: '#dbdbdb', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8 },
    link: { color: '#0095f6', fontWeight: '600' },
    linkDisabled: { color: '#b2dffc', fontWeight: '600' },
})

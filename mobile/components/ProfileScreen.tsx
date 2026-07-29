// 프로필 화면 본문.
//
// 내 프로필 탭과 남의 프로필 라우트가 같은 화면을 쓴다. 둘을 따로 만들면 한쪽만
// 고쳐지는 날이 온다.

import { ActivityIndicator, FlatList, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { useRouter } from 'expo-router'
import { pickVariant } from '@photogram/client-core'
import { useProfile } from '@/hooks/useProfile'
import { useAuth } from '@/contexts/AuthContext'

const COLUMNS = 3
const GAP = 2

export function ProfileScreen({ username, showSignOut = false }: { username: string; showSignOut?: boolean }) {
    const router = useRouter()
    const { width } = useWindowDimensions()
    const { signOut } = useAuth()
    const { profile, posts, loading, error, locked } = useProfile(username)

    const cell = (width - GAP * (COLUMNS - 1)) / COLUMNS

    if (loading) return <View style={styles.center}><ActivityIndicator /></View>
    if (error !== null || !profile) {
        return <View style={styles.center}><Text style={styles.error}>{error ?? '프로필을 찾을 수 없습니다.'}</Text></View>
    }

    return (
        <FlatList
            data={posts}
            numColumns={COLUMNS}
            keyExtractor={(post) => post.id}
            columnWrapperStyle={{ gap: GAP }}
            contentContainerStyle={{ gap: GAP }}
            ListHeaderComponent={
                <View style={styles.header}>
                    <Text style={styles.username}>{profile.username}</Text>
                    <Text style={styles.name}>{profile.displayName}</Text>
                    {profile.bio !== null && <Text style={styles.bio}>{profile.bio}</Text>}

                    <View style={styles.counts}>
                        <Text><Text style={styles.bold}>{profile.postCount}</Text> 게시물</Text>
                        <Text><Text style={styles.bold}>{profile.followerCount}</Text> 팔로워</Text>
                        <Text><Text style={styles.bold}>{profile.followingCount}</Text> 팔로잉</Text>
                    </View>

                    {showSignOut && (
                        <Pressable onPress={() => void signOut()} style={styles.signOut}>
                            <Text style={styles.link}>로그아웃</Text>
                        </Pressable>
                    )}
                </View>
            }
            ListEmptyComponent={
                <View style={styles.center}>
                    <Text style={styles.muted}>
                        {locked
                            ? '비공개 계정입니다. 팔로우 승인 후 게시물을 볼 수 있습니다.'
                            : '아직 게시물이 없습니다.'}
                    </Text>
                </View>
            }
            renderItem={({ item }) => {
                const cover = item.media[0]
                const variant = cover ? pickVariant(cover, 'THUMB') : null
                return (
                    <Pressable onPress={() => router.push(`/post/${item.id}`)}>
                        {variant ? (
                            <Image source={{ uri: variant.url }} style={{ width: cell, height: cell }} />
                        ) : (
                            <View style={[styles.placeholder, { width: cell, height: cell }]} />
                        )}
                    </Pressable>
                )
            }}
        />
    )
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    header: { padding: 16, gap: 4 },
    username: { fontSize: 20 },
    name: { fontWeight: '600' },
    bio: { lineHeight: 20 },
    counts: { flexDirection: 'row', gap: 24, paddingTop: 12 },
    bold: { fontWeight: '600' },
    signOut: { paddingTop: 16 },
    link: { color: '#0095f6' },
    muted: { color: '#8e8e8e', textAlign: 'center' },
    error: { color: '#ed4956', textAlign: 'center' },
    placeholder: { backgroundColor: '#efefef' },
})

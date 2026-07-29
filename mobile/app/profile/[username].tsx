import { useLocalSearchParams } from 'expo-router'
import { ProfileScreen } from '@/components/ProfileScreen'

export default function ProfileRoute() {
    const { username } = useLocalSearchParams<{ username: string }>()
    return <ProfileScreen username={username} />
}

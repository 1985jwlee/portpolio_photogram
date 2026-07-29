// 토큰 저장 — 웹과 갈리는 유일한 지점.
//
// 웹은 세션 토큰을 HttpOnly 쿠키에 둔다. 페이지 스크립트가 읽을 수 없어 XSS 로 탈취되지
// 않는다. React Native 에는 HttpOnly 개념이 없다 — 쿠키 저장소가 있어도 JS 가 다 읽는다.
//
// 그래서 OS 보안 저장소를 쓴다. iOS Keychain / Android Keystore 는 앱 샌드박스 밖에서
// 암호화되고, 루팅되지 않은 기기에서는 다른 앱이 읽지 못한다. AsyncStorage 는 평문
// 파일이라 기기를 물리적으로 확보하면 그대로 읽힌다.
//
// 서버는 이 차이를 모른다 — authguard 가 쿠키를 먼저 보고 없으면 Bearer 헤더를 읽으므로,
// 인가 로직은 하나이고 클라이언트만 다르다.

import * as SecureStore from 'expo-secure-store'

const ACCESS_KEY = 'photogram.auth'
const REFRESH_KEY = 'photogram.refresh'

/**
 * 메모리 캐시.
 *
 * SecureStore 접근은 네이티브 브리지를 건너므로 요청마다 하면 눈에 띄게 느리다.
 * 프로세스가 살아 있는 동안만 유지되고, 앱이 죽으면 저장소에서 다시 읽는다.
 */
let cachedAccess: string | null | undefined
let cachedRefresh: string | null | undefined

const OPTIONS: SecureStore.SecureStoreOptions = {
    // 기기 잠금 해제 후에만 접근. 백그라운드에서 토큰을 읽을 일이 없으므로 가장 좁게 잡는다.
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
}

export async function readAccessToken(): Promise<string | null> {
    if (cachedAccess !== undefined) return cachedAccess
    try {
        cachedAccess = await SecureStore.getItemAsync(ACCESS_KEY, OPTIONS)
    } catch {
        // 보안 저장소 접근 실패(기기 정책 등)는 "토큰 없음" 으로 다룬다. 예외를 던지면
        // 앱이 로그인 화면조차 못 그린다.
        cachedAccess = null
    }
    return cachedAccess
}

export async function readRefreshToken(): Promise<string | null> {
    if (cachedRefresh !== undefined) return cachedRefresh
    try {
        cachedRefresh = await SecureStore.getItemAsync(REFRESH_KEY, OPTIONS)
    } catch {
        cachedRefresh = null
    }
    return cachedRefresh
}

export async function saveSession(accessToken: string, refreshToken: string): Promise<void> {
    cachedAccess = accessToken
    cachedRefresh = refreshToken
    await Promise.all([
        SecureStore.setItemAsync(ACCESS_KEY, accessToken, OPTIONS),
        SecureStore.setItemAsync(REFRESH_KEY, refreshToken, OPTIONS),
    ])
}

/**
 * 세션 삭제.
 *
 * 캐시를 **먼저** 비운다. 저장소 삭제가 실패해도 진행 중인 요청이 죽은 토큰을 쓰지 않는다 —
 * 순서를 뒤집으면 로그아웃했는데 다음 요청이 옛 토큰으로 나가는 창이 생긴다.
 */
export async function clearSession(): Promise<void> {
    cachedAccess = null
    cachedRefresh = null
    await Promise.allSettled([
        SecureStore.deleteItemAsync(ACCESS_KEY, OPTIONS),
        SecureStore.deleteItemAsync(REFRESH_KEY, OPTIONS),
    ])
}

/** 테스트·개발 도구용. 캐시만 비워 저장소에서 다시 읽게 한다. */
export function invalidateCache(): void {
    cachedAccess = undefined
    cachedRefresh = undefined
}

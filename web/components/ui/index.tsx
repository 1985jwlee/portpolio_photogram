// UIObject 래퍼.
//
// Present 계층은 여기서만 UI 원자를 가져온다. 목적은 두 가지다:
//   - 스타일 훅이 한 곳에 모인다. 클래스명 규칙이 컴포넌트마다 흩어지면 테마 변경이
//     수백 파일 수정이 된다.
//   - 접근성 기본값을 강제한다. 아래 UIButton 은 type 을 명시하지 않으면 button 으로
//     둔다 — 폼 안의 <button> 기본값은 submit 이라, 좋아요 버튼이 폼을 제출한다.

import type { ButtonHTMLAttributes, HTMLAttributes, ImgHTMLAttributes, ReactNode } from 'react'

const cx = (base: string, extra?: string) => (extra ? `${base} ${extra}` : base)

interface UIButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'primary' | 'ghost' | 'danger'
    loading?: boolean
}

export function UIButton({ variant = 'ghost', loading, className, children, disabled, type, ...rest }: UIButtonProps) {
    return (
        <button
            // 명시하지 않으면 submit 이다. 폼 안의 액션 버튼이 의도치 않게 제출을 일으킨다.
            type={type ?? 'button'}
            className={cx(`pg-btn pg-btn--${variant}`, className)}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            {...rest}
        >
            {children}
        </button>
    )
}

interface UIAvatarProps {
    src: string | null
    alt: string
    size?: 24 | 32 | 44 | 88
}

export function UIAvatar({ src, alt, size = 32 }: UIAvatarProps) {
    if (!src) {
        // 이름 첫 글자로 대체한다. 빈 img 는 깨진 아이콘을 그리고, 그것이 프로필마다
        // 반복되면 서비스 전체가 고장난 것처럼 보인다.
        return (
            <span className={`pg-avatar pg-avatar--${size} pg-avatar--fallback`} aria-hidden="true">
                {[...alt][0]?.toUpperCase() ?? '?'}
            </span>
        )
    }
    return (
        <img
            className={`pg-avatar pg-avatar--${size}`}
            src={src}
            alt={alt}
            width={size}
            height={size}
            loading="lazy"
        />
    )
}

interface UIImageProps extends ImgHTMLAttributes<HTMLImageElement> {
    /** 종횡비 유지를 위해 필수. 없으면 로드 시 레이아웃이 밀린다(CLS). */
    width: number
    height: number
}

export function UIImage({ className, width, height, alt, ...rest }: UIImageProps) {
    return (
        <img
            className={cx('pg-image', className)}
            width={width}
            height={height}
            // 명시적 치수 + aspect-ratio 로 로드 전에 자리를 잡는다. 없으면 이미지가
            // 도착할 때마다 아래 내용이 튀어 오른다.
            style={{ aspectRatio: `${width} / ${height}` }}
            alt={alt}
            loading="lazy"
            decoding="async"
            {...rest}
        />
    )
}

export function UICard({ className, children, ...rest }: HTMLAttributes<HTMLElement>) {
    return <article className={cx('pg-card', className)} {...rest}>{children}</article>
}

export function UISpinner({ label = '불러오는 중' }: { label?: string }) {
    return (
        <div className="pg-spinner" role="status" aria-live="polite">
            <span className="pg-visually-hidden">{label}</span>
        </div>
    )
}

export function UIAlert({ tone = 'error', children }: { tone?: 'error' | 'info'; children: ReactNode }) {
    return (
        // assertive 는 오류에만 쓴다. 정보성 메시지까지 즉시 읽어주면 스크린리더 사용자의
        // 현재 작업이 계속 끊긴다.
        <div className={`pg-alert pg-alert--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
            {children}
        </div>
    )
}

export function UIEmpty({ children }: { children: ReactNode }) {
    return <p className="pg-empty">{children}</p>
}

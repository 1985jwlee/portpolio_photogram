import { Page500PostDetail } from '@/pagecomponents/Page500PostDetail'

export default async function PostRoute({ params }: { params: Promise<{ postId: string }> }) {
    const { postId } = await params
    return <Page500PostDetail postId={postId} />
}

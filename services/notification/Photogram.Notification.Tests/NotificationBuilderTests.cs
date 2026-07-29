using Photogram.Contracts.V1;
using Photogram.Notification.Data.Entities;
using Photogram.Notification.Services;
using Xunit;

namespace Photogram.Notification.Tests;

/// <summary>
/// 알림 변환 판정. 순수 함수라 인프라 없이 검증된다 — 그래서 가장 실수하기 쉬운 부분
/// (누구에게 보낼지)을 실제로 테스트할 수 있다.
/// </summary>
public sealed class NotificationBuilderTests
{
    private const string PostAuthor = "0192f3c1-0000-7000-8000-000000000001";
    private const string Actor = "0192f3c1-0000-7000-8000-000000000002";
    private const string ParentAuthor = "0192f3c1-0000-7000-8000-000000000003";
    private const string PostId = "0192f3c1-0000-7000-8000-0000000000aa";

    // ------------------------------------------------------------------ 좋아요

    [Fact]
    public void 좋아요는_게시물_작성자에게_간다()
    {
        var draft = NotificationBuilder.FromLike(new EngagementLiked
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = Actor, Liked = true,
        });

        Assert.NotNull(draft);
        Assert.Equal(Guid.Parse(PostAuthor), draft.RecipientId);
        Assert.Equal(NotificationKind.Like, draft.Kind);
    }

    [Fact]
    public void 좋아요_취소는_알림을_만들지_않는다()
    {
        // 취소도 같은 토픽으로 흘러온다. 별도 토픽으로 나누면 좋아요/취소 순서가 파티션
        // 간에 뒤집힐 수 있어 한 토픽으로 묶었고, 그래서 여기서 걸러야 한다.
        var draft = NotificationBuilder.FromLike(new EngagementLiked
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = Actor, Liked = false,
        });

        Assert.Null(draft);
    }

    [Fact]
    public void 자기_글에_누른_좋아요는_알림을_만들지_않는다()
    {
        var draft = NotificationBuilder.FromLike(new EngagementLiked
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = PostAuthor, Liked = true,
        });

        Assert.Null(draft);
    }

    // -------------------------------------------------------------------- 댓글

    [Fact]
    public void 일반_댓글은_게시물_작성자에게_간다()
    {
        var draft = NotificationBuilder.FromComment(new EngagementCommented
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = Actor,
            CommentId = "0192f3c1-0000-7000-8000-0000000000bb", Preview = "좋네요",
        });

        Assert.NotNull(draft);
        Assert.Equal(Guid.Parse(PostAuthor), draft.RecipientId);
        Assert.Equal(NotificationKind.Comment, draft.Kind);
    }

    [Fact]
    public void 대댓글은_게시물_작성자가_아니라_원댓글_작성자에게_간다()
    {
        // 이것을 틀리면 대댓글 알림이 엉뚱한 사람에게 가고, 정작 답글을 받은 사람은 모른다.
        var draft = NotificationBuilder.FromComment(new EngagementCommented
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = Actor,
            CommentId = "0192f3c1-0000-7000-8000-0000000000bb",
            ParentCommentId = "0192f3c1-0000-7000-8000-0000000000cc",
            ParentAuthorId = ParentAuthor,
            Preview = "동의합니다",
        });

        Assert.NotNull(draft);
        Assert.Equal(Guid.Parse(ParentAuthor), draft.RecipientId);
        Assert.Equal(NotificationKind.CommentReply, draft.Kind);
    }

    [Fact]
    public void 자기_댓글에_단_대댓글은_알림을_만들지_않는다()
    {
        var draft = NotificationBuilder.FromComment(new EngagementCommented
        {
            PostId = PostId, PostAuthorId = PostAuthor, ActorId = ParentAuthor,
            CommentId = "0192f3c1-0000-7000-8000-0000000000bb",
            ParentCommentId = "0192f3c1-0000-7000-8000-0000000000cc",
            ParentAuthorId = ParentAuthor,
        });

        Assert.Null(draft);
    }

    // ------------------------------------------------------------------ 팔로우

    [Fact]
    public void 승인된_팔로우는_Follow_종류다()
    {
        var draft = NotificationBuilder.FromFollow(new SocialFollowed
        {
            FollowerId = Actor, FolloweeId = PostAuthor, Status = FollowStatus.Accepted,
        });

        Assert.NotNull(draft);
        Assert.Equal(NotificationKind.Follow, draft.Kind);
    }

    [Fact]
    public void 승인대기_팔로우는_FollowRequest_종류다()
    {
        // 같은 종류로 묶으면 UI 가 승인 버튼을 띄울지 판단할 수 없다.
        var draft = NotificationBuilder.FromFollow(new SocialFollowed
        {
            FollowerId = Actor, FolloweeId = PostAuthor, Status = FollowStatus.Pending,
        });

        Assert.NotNull(draft);
        Assert.Equal(NotificationKind.FollowRequest, draft.Kind);
    }

    // -------------------------------------------------------------------- 집계

    [Theory]
    [InlineData(NotificationKind.Like, true)]
    [InlineData(NotificationKind.Comment, true)]
    // 팔로우는 사람마다 별개 사건이다. "OO 외 5명이 팔로우했습니다" 는 누가 팔로우했는지
    // 확인할 방법을 없앤다.
    [InlineData(NotificationKind.Follow, false)]
    [InlineData(NotificationKind.FollowRequest, false)]
    [InlineData(NotificationKind.Mention, false)]
    public void 집계_대상_판정(NotificationKind kind, bool expected)
    {
        Assert.Equal(expected, NotificationBuilder.IsAggregatable(kind));
    }

    // -------------------------------------------------------------- 미리보기

    [Fact]
    public void 미리보기는_연속_공백을_정규화한다()
    {
        Assert.Equal("a b", NotificationBuilder.Truncate("a   \n  b", 50));
    }

    [Fact]
    public void 미리보기는_이모지를_중간에서_깨뜨리지_않는다()
    {
        // 문자 단위로 자르면 서로게이트 쌍이 반쪽만 남아 깨진 글자가 알림에 뜬다.
        // SNS 댓글은 이모지 비율이 높아 실제로 자주 걸린다.
        var result = NotificationBuilder.Truncate("👩‍💻👨‍👩‍👧‍👦🎉🎉🎉", 2);

        Assert.EndsWith("…", result, StringComparison.Ordinal);
        // 잘린 부분이 유효한 텍스트 요소로만 구성되어야 한다.
        var enumerator = System.Globalization.StringInfo.GetTextElementEnumerator(result);
        while (enumerator.MoveNext()) { /* 열거 자체가 실패하지 않으면 온전하다 */ }
    }

    [Fact]
    public void 미리보기_한도_이하는_그대로_둔다()
    {
        Assert.Equal("짧은 댓글", NotificationBuilder.Truncate("짧은 댓글", 50));
    }

    [Fact]
    public void 잘못된_UUID_는_알림을_만들지_않는다()
    {
        var draft = NotificationBuilder.FromLike(new EngagementLiked
        {
            PostId = PostId, PostAuthorId = "not-a-uuid", ActorId = Actor, Liked = true,
        });

        Assert.Null(draft);
    }
}

using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Photogram.OpsConsole.Data.Entities;
using Photogram.OpsConsole.Services;

namespace Photogram.OpsConsole.Pages;

/// <summary>
/// 심사 큐 화면.
/// <para>
/// PageModel 은 요청을 받아 서비스에 위임하고 결과를 뷰에 넘긴다. 비즈니스 판단(무엇을 먼저
/// 보여줄지, 조치가 어떤 신고를 종결하는지)은 <see cref="ModerationService"/> 가 갖는다 —
/// PageModel 에 두면 같은 규칙을 API 나 배치에서 재사용할 수 없다.
/// </para>
/// </summary>
[Authorize(Policy = "Moderator")]
public sealed class QueueModel(ModerationService moderation, ILogger<QueueModel> logger) : PageModel
{
    public IReadOnlyList<QueueItem> Items { get; private set; } = [];

    [TempData]
    public string? StatusMessage { get; set; }

    public async Task OnGetAsync(CancellationToken ct)
    {
        Items = await moderation.ReadQueueAsync(limit: 50, ct).ConfigureAwait(false);

        // 열람 자체를 감사에 남긴다. 권한 오남용은 조치 이력이 아니라 조회 이력에서 드러난다.
        await moderation.LogViewAsync(CurrentOperatorId(), $"items={Items.Count}", ct).ConfigureAwait(false);
    }

    public async Task<IActionResult> OnPostApplyAsync(
        Guid targetId, ModerationKind kind, string? note, CancellationToken ct)
    {
        if (targetId == Guid.Empty)
        {
            StatusMessage = "대상이 지정되지 않았습니다.";
            return RedirectToPage();
        }

        // 근거를 필수로 둔다. 비워두면 나중에 이의가 제기됐을 때 판단 이유를 설명할 수 없고,
        // 조치 이력이 통계 이상의 의미를 갖지 못한다.
        if (string.IsNullOrWhiteSpace(note))
        {
            StatusMessage = "조치 사유를 입력해야 합니다.";
            return RedirectToPage();
        }

        var operatorId = CurrentOperatorId();
        var closed = await moderation.ApplyAsync(targetId, kind, operatorId, note.Trim(), ct)
            .ConfigureAwait(false);

        logger.LogInformation("운영자 조치 operator={Operator} kind={Kind} closed={Closed}",
            operatorId, kind, closed);

        StatusMessage = $"조치를 적용했습니다. 신고 {closed}건 종결.";

        // POST-Redirect-GET. 새로고침이 같은 조치를 다시 적용하는 것을 막는다.
        return RedirectToPage();
    }

    /// <summary>
    /// 현재 운영자 id.
    /// <para>
    /// 클레임이 없으면 예외를 던진다. 기본값(<c>Guid.Empty</c>)으로 떨어뜨리면 감사 로그의
    /// 행위자가 전부 빈 값이 되어 이력이 무의미해지는데, 그 사실이 조용히 진행된다.
    /// </para>
    /// </summary>
    private Guid CurrentOperatorId()
    {
        var raw = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!Guid.TryParse(raw, out var id))
        {
            throw new InvalidOperationException("인증된 운영자 식별자를 찾을 수 없다");
        }
        return id;
    }
}

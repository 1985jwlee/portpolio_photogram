using System.Diagnostics;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace Photogram.OpsConsole.Pages;

/// <summary>
/// 처리되지 않은 예외 화면(<c>UseExceptionHandler("/Error")</c>).
/// <para>
/// <c>[AllowAnonymous]</c> 가 필요하다. 인증 미들웨어보다 뒤에서 터진 예외라면 이 시점의
/// 사용자는 미인증일 수 있고, 그때 인가를 요구하면 오류 화면 대신 로그인으로 튕겨
/// 원래 무엇이 실패했는지가 사라진다.
/// </para>
/// </summary>
[AllowAnonymous]
[ResponseCache(Duration = 0, Location = ResponseCacheLocation.None, NoStore = true)]
public sealed class ErrorModel : PageModel
{
    public string? RequestId { get; private set; }

    public void OnGet()
    {
        // Activity.Id 를 우선한다. 분산 추적이 켜져 있으면 이 값으로 다른 서비스의 로그까지 이어진다.
        RequestId = Activity.Current?.Id ?? HttpContext.TraceIdentifier;
    }
}

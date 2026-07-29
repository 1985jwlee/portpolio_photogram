using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Photogram.OpsConsole.Services;

namespace Photogram.OpsConsole.Pages;

/// <summary>
/// 운영자 로그인.
/// <para>
/// <c>[AllowAnonymous]</c> 가 필수다. Program.cs 의 <c>FallbackPolicy</c> 가 모든 페이지에 인증을
/// 요구하므로, 이것이 없으면 로그인 페이지 자신이 인증을 요구하고 → 로그인 페이지로
/// 리다이렉트하고 → 다시 인증을 요구하는 무한 루프가 된다. 콘솔에 들어갈 방법이 사라진다.
/// </para>
/// </summary>
[AllowAnonymous]
public sealed class LoginModel(OperatorDirectory directory, ILogger<LoginModel> logger) : PageModel
{
    [BindProperty]
    public string Username { get; set; } = string.Empty;

    [BindProperty]
    public string Password { get; set; } = string.Empty;

    public string? ErrorMessage { get; private set; }

    public IActionResult OnGet(string? returnUrl = null)
    {
        // 이미 로그인한 상태로 다시 오면 큐로 보낸다. 폼을 또 보여줄 이유가 없다.
        if (User.Identity?.IsAuthenticated == true)
        {
            return RedirectToPage("/Queue");
        }

        ViewData["ReturnUrl"] = SafeReturnUrl(returnUrl);
        return Page();
    }

    public async Task<IActionResult> OnPostAsync(string? returnUrl = null)
    {
        var safeReturnUrl = SafeReturnUrl(returnUrl);
        ViewData["ReturnUrl"] = safeReturnUrl;

        var account = directory.Verify(Username, Password);
        if (account is null)
        {
            // 어느 쪽이 틀렸는지 말하지 않는다. "그런 사용자 없음" 은 사용자명 목록을 알려준다.
            ErrorMessage = "사용자명 또는 비밀번호가 올바르지 않습니다.";

            // 실패를 남긴다. 크리덴셜 스터핑은 성공 로그가 아니라 실패의 밀도로 드러난다.
            logger.LogWarning("운영 콘솔 로그인 실패 username={Username} remote={Remote}",
                Username, HttpContext.Connection.RemoteIpAddress);

            return Page();
        }

        var identity = new ClaimsIdentity(
            [
                new Claim(ClaimTypes.NameIdentifier, account.Id.ToString()),
                new Claim(ClaimTypes.Name, account.DisplayName ?? account.Username),
                new Claim(ClaimTypes.Role, account.Role),
            ],
            CookieAuthenticationDefaults.AuthenticationScheme);

        await HttpContext.SignInAsync(
            CookieAuthenticationDefaults.AuthenticationScheme,
            new ClaimsPrincipal(identity)).ConfigureAwait(false);

        logger.LogInformation("운영 콘솔 로그인 operator={Operator} role={Role}", account.Id, account.Role);

        return LocalRedirect(safeReturnUrl);
    }

    public async Task<IActionResult> OnPostLogoutAsync()
    {
        await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme).ConfigureAwait(false);
        return RedirectToPage("/Login");
    }

    /// <summary>
    /// 열린 리다이렉트 방지.
    /// <para>
    /// <c>returnUrl</c> 은 사용자가 넣은 값이다. 검사 없이 쓰면 로그인 직후 외부 사이트로
    /// 보낼 수 있고, 운영 콘솔 도메인에서 출발했다는 사실이 그 링크에 신뢰를 준다.
    /// <c>IsLocalUrl</c> 은 <c>//evil.com</c> 같은 스킴 상대 URL 도 거른다.
    /// </para>
    /// </summary>
    private string SafeReturnUrl(string? returnUrl)
        => !string.IsNullOrEmpty(returnUrl) && Url.IsLocalUrl(returnUrl) ? returnUrl : Url.Content("~/Queue");
}

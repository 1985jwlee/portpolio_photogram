using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace Photogram.OpsConsole.Pages;

/// <summary>
/// 인가 실패 화면(<c>AccessDeniedPath</c>).
/// <para>
/// <c>[AllowAnonymous]</c> 를 붙인다. 붙이지 않으면 FallbackPolicy 가 이 페이지에도 인가를
/// 요구해서, 인가에 실패한 사용자를 인가가 필요한 페이지로 보내는 루프가 된다.
/// </para>
/// </summary>
[AllowAnonymous]
public sealed class DeniedModel : PageModel;

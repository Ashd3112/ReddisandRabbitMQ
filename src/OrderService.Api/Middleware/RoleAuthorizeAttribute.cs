using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace OrderService.Api.Middleware;

/// <summary>
/// Action filter attribute that checks X-User-Role header for RBAC.
/// Usage: [RoleAuthorize("admin", "manager")]
/// </summary>
[AttributeUsage(AttributeTargets.Method | AttributeTargets.Class)]
public class RoleAuthorizeAttribute : Attribute, IAuthorizationFilter
{
    private readonly string[] _allowedRoles;

    public RoleAuthorizeAttribute(params string[] roles)
    {
        _allowedRoles = roles.Select(r => r.ToLowerInvariant()).ToArray();
    }

    public void OnAuthorization(AuthorizationFilterContext context)
    {
        var userRole = context.HttpContext.Request.Headers["X-User-Role"].FirstOrDefault();

        if (string.IsNullOrEmpty(userRole))
        {
            context.Result = new JsonResult(new { error = "Authentication required. No role header provided." })
            {
                StatusCode = 401
            };
            return;
        }

        if (!_allowedRoles.Contains(userRole.ToLowerInvariant()))
        {
            context.Result = new JsonResult(new { error = $"Forbidden. Role '{userRole}' does not have permission for this action." })
            {
                StatusCode = 403
            };
        }
    }
}

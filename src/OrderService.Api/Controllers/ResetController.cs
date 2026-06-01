using Microsoft.AspNetCore.Mvc;
using OrderService.Api.Middleware;
using OrderService.Api.Services;

namespace OrderService.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class ResetController : ControllerBase
{
    private readonly SeedService _seed;
    private readonly SseService _sse;
    private readonly ILogger<ResetController> _logger;

    public ResetController(SeedService seed, SseService sse, ILogger<ResetController> logger)
    {
        _seed = seed;
        _sse = sse;
        _logger = logger;
    }

    /// <summary>
    /// POST /api/reset — Reset the database and re-seed (Admin only).
    /// </summary>
    [HttpPost]
    [RoleAuthorize("admin")]
    public async Task<IActionResult> Reset()
    {
        try
        {
            await _seed.SeedAsync();
            await _sse.BroadcastAsync(new
            {
                @event = "system.reset",
                timestamp = DateTime.UtcNow.ToString("O")
            });
            return Ok(new { message = "Database reset and seeded successfully." });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error resetting database");
            return StatusCode(500, new { error = "Failed to reset database." });
        }
    }
}

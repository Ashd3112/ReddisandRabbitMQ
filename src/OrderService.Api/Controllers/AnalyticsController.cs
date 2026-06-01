using Microsoft.AspNetCore.Mvc;
using OrderService.Api.Models;
using OrderService.Api.Services;

namespace OrderService.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AnalyticsController : ControllerBase
{
    private readonly RedisService _redis;
    private readonly ILogger<AnalyticsController> _logger;

    public AnalyticsController(RedisService redis, ILogger<AnalyticsController> logger)
    {
        _redis = redis;
        _logger = logger;
    }

    /// <summary>
    /// GET /api/analytics — Get metrics and leaderboard from Redis.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> GetAnalytics()
    {
        try
        {
            var totalOrders = await _redis.StringGetAsync("metrics:total_orders") ?? "0";
            var processedOrders = await _redis.StringGetAsync("metrics:processed_orders") ?? "0";
            var successfulOrders = await _redis.StringGetAsync("metrics:successful_orders") ?? "0";
            var failedOrders = await _redis.StringGetAsync("metrics:failed_orders") ?? "0";
            var totalRevenue = await _redis.StringGetAsync("metrics:total_revenue") ?? "0";

            // Fetch leaderboard (ascending order from ZSET, then reverse for desc)
            var leaderboardRaw = await _redis.SortedSetRangeByRankWithScoresAsync("sales:leaderboard");
            var leaderboard = leaderboardRaw
                .Select(e => new LeaderboardEntry
                {
                    ProductId = e.Element.ToString(),
                    UnitsSold = e.Score
                })
                .Reverse()
                .ToList();

            var response = new AnalyticsResponse
            {
                Metrics = new MetricsData
                {
                    TotalOrders = int.TryParse(totalOrders, out var to) ? to : 0,
                    ProcessedOrders = int.TryParse(processedOrders, out var po) ? po : 0,
                    SuccessfulOrders = int.TryParse(successfulOrders, out var so) ? so : 0,
                    FailedOrders = int.TryParse(failedOrders, out var fo) ? fo : 0,
                    TotalRevenue = double.TryParse(totalRevenue, out var tr) ? tr : 0
                },
                Leaderboard = leaderboard
            };

            return Ok(response);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching analytics");
            return StatusCode(500, new { error = "Failed to fetch analytics from Redis." });
        }
    }
}

using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace OrderService.Api.Services;

public class RedisHealthCheck : IHealthCheck
{
    private readonly RedisService _redisService;

    public RedisHealthCheck(RedisService redisService)
    {
        _redisService = redisService;
    }

    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        try
        {
            // Perform a Ping on Redis database
            var reply = await _redisService.Database.PingAsync();
            return HealthCheckResult.Healthy($"Redis is healthy. Ping response time: {reply.TotalMilliseconds:F2}ms");
        }
        catch (Exception ex)
        {
            return HealthCheckResult.Unhealthy("Redis is unhealthy.", ex);
        }
    }
}

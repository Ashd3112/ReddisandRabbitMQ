using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace OrderService.Api.Services;

public class RabbitMqHealthCheck : IHealthCheck
{
    private readonly RabbitMqService _rabbitMqService;

    public RabbitMqHealthCheck(RabbitMqService rabbitMqService)
    {
        _rabbitMqService = rabbitMqService;
    }

    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        try
        {
            if (_rabbitMqService.IsConnected)
            {
                return Task.FromResult(HealthCheckResult.Healthy("RabbitMQ is healthy."));
            }
            return Task.FromResult(HealthCheckResult.Unhealthy("RabbitMQ is disconnected."));
        }
        catch (Exception ex)
        {
            return Task.FromResult(HealthCheckResult.Unhealthy("RabbitMQ check failed.", ex));
        }
    }
}

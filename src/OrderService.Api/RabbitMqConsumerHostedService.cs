using System.Text.Json;
using OrderService.Api.Services;

namespace OrderService.Api;

/// <summary>
/// Background hosted service that connects to RabbitMQ on startup,
/// seeds Redis if empty, and relays order.* messages to SSE clients.
/// </summary>
public class RabbitMqConsumerHostedService : IHostedService
{
    private readonly RabbitMqService _rabbitMq;
    private readonly SseService _sse;
    private readonly SeedService _seed;
    private readonly ILogger<RabbitMqConsumerHostedService> _logger;

    public RabbitMqConsumerHostedService(
        RabbitMqService rabbitMq,
        SseService sse,
        SeedService seed,
        ILogger<RabbitMqConsumerHostedService> logger)
    {
        _rabbitMq = rabbitMq;
        _sse = sse;
        _seed = seed;
        _logger = logger;
    }

    public async Task StartAsync(CancellationToken cancellationToken)
    {
        // 1. Connect to RabbitMQ
        await _rabbitMq.ConnectAsync(cancellationToken);

        // 2. Seed Redis if needed
        await _seed.SeedIfEmptyAsync();

        // 3. Setup consumer for order.* events to relay to SSE
        await _rabbitMq.ConsumeAsync("order.*", async (routingKey, body) =>
        {
            _logger.LogInformation("Received message [{RoutingKey}] for SSE relay", routingKey);

            var data = JsonSerializer.Deserialize<JsonElement>(body);
            await _sse.BroadcastAsync(new
            {
                @event = routingKey,
                data
            });
        }, cancellationToken);

        _logger.LogInformation("RabbitMQ consumer started. Relaying order.* events to SSE clients.");
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        _logger.LogInformation("RabbitMQ consumer stopping.");
        return Task.CompletedTask;
    }
}

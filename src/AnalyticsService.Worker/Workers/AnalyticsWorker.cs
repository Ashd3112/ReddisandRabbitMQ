using System.Text;
using System.Text.Json;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using StackExchange.Redis;
using Polly;
using Polly.Retry;

namespace AnalyticsService.Worker.Workers;

/// <summary>
/// Background worker that consumes order.processed and order.failed messages,
/// and updates analytics metrics and sales leaderboard in Redis.
/// Enhanced with Polly retries, DLQ setup, and idempotency checking.
/// </summary>
public class AnalyticsWorker : BackgroundService
{
    private readonly ILogger<AnalyticsWorker> _logger;
    private readonly IConfiguration _configuration;
    private IConnectionMultiplexer? _redisConnection;
    private IDatabase? _redisDb;
    private IConnection? _rabbitConnection;
    private IChannel? _rabbitChannel;
    private readonly ResiliencePipeline _resiliencePipeline;

    private const string ExchangeName = "microservices_orders";
    private const string QueueName = "analytics_queue";

    public AnalyticsWorker(ILogger<AnalyticsWorker> logger, IConfiguration configuration)
    {
        _logger = logger;
        _configuration = configuration;

        // Configure Polly retry strategy for Redis and RabbitMQ operations
        _resiliencePipeline = new ResiliencePipelineBuilder()
            .AddRetry(new RetryStrategyOptions
            {
                ShouldHandle = new PredicateBuilder()
                    .Handle<RedisException>()
                    .Handle<RedisTimeoutException>()
                    .Handle<TimeoutException>(),
                BackoffType = DelayBackoffType.Exponential,
                UseJitter = true,
                MaxRetryAttempts = 3,
                Delay = TimeSpan.FromSeconds(1)
            })
            .Build();
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await ConnectRedisAsync(stoppingToken);
        await ConnectRabbitMqAsync(stoppingToken);
        await StartConsumingAsync(stoppingToken);

        try
        {
            await Task.Delay(Timeout.Infinite, stoppingToken);
        }
        catch (OperationCanceledException) { }
    }

    private async Task ConnectRedisAsync(CancellationToken ct)
    {
        var connectionString = _configuration.GetValue<string>("Redis:ConnectionString") ?? "localhost:6379";
        var options = ConfigurationOptions.Parse(connectionString);
        options.AbortOnConnectFail = false;
        options.ConnectRetry = 10;
        options.ConnectTimeout = 5000;

        var connectPipeline = new ResiliencePipelineBuilder()
            .AddRetry(new RetryStrategyOptions
            {
                ShouldHandle = new PredicateBuilder().Handle<Exception>(),
                BackoffType = DelayBackoffType.Exponential,
                UseJitter = true,
                MaxRetryAttempts = 10,
                Delay = TimeSpan.FromSeconds(2)
            })
            .Build();

        await connectPipeline.ExecuteAsync(async token =>
        {
            _redisConnection = await ConnectionMultiplexer.ConnectAsync(options);
            _redisDb = _redisConnection.GetDatabase();
            _logger.LogInformation("Analytics Service connected to Redis.");
        }, ct);
    }

    private async Task ConnectRabbitMqAsync(CancellationToken ct)
    {
        var connectionString = _configuration.GetValue<string>("RabbitMQ:ConnectionString") ?? "amqp://guest:guest@localhost:5672";
        var factory = new ConnectionFactory 
        { 
            Uri = new Uri(connectionString),
            AutomaticRecoveryEnabled = true,
            NetworkRecoveryInterval = TimeSpan.FromSeconds(5)
        };

        var connectPipeline = new ResiliencePipelineBuilder()
            .AddRetry(new RetryStrategyOptions
            {
                ShouldHandle = new PredicateBuilder().Handle<Exception>(),
                BackoffType = DelayBackoffType.Exponential,
                UseJitter = true,
                MaxRetryAttempts = 10,
                Delay = TimeSpan.FromSeconds(2)
            })
            .Build();

        await connectPipeline.ExecuteAsync(async token =>
        {
            _rabbitConnection = await factory.CreateConnectionAsync(token);
            _rabbitChannel = await _rabbitConnection.CreateChannelAsync(cancellationToken: token);

            var dlxName = ExchangeName + ".dlx";
            var dlqName = QueueName + ".dlq";

            // Declare Dead Letter Exchange & Queue
            await _rabbitChannel.ExchangeDeclareAsync(
                exchange: dlxName,
                type: ExchangeType.Direct,
                durable: true,
                cancellationToken: token);

            await _rabbitChannel.QueueDeclareAsync(
                queue: dlqName,
                durable: true,
                exclusive: false,
                autoDelete: false,
                cancellationToken: token);

            await _rabbitChannel.QueueBindAsync(
                queue: dlqName,
                exchange: dlxName,
                routingKey: "dead-letter",
                cancellationToken: token);

            await _rabbitChannel.ExchangeDeclareAsync(
                exchange: ExchangeName,
                type: ExchangeType.Topic,
                durable: true,
                cancellationToken: token);

            // Declare Queue with DLX
            var arguments = new Dictionary<string, object?>
            {
                { "x-dead-letter-exchange", dlxName },
                { "x-dead-letter-routing-key", "dead-letter" }
            };

            await _rabbitChannel.QueueDeclareAsync(
                queue: QueueName,
                durable: true,
                exclusive: false,
                autoDelete: false,
                arguments: arguments,
                cancellationToken: token);

            // Bind to both processed and failed events
            await _rabbitChannel.QueueBindAsync(
                queue: QueueName,
                exchange: ExchangeName,
                routingKey: "order.processed",
                cancellationToken: token);

            await _rabbitChannel.QueueBindAsync(
                queue: QueueName,
                exchange: ExchangeName,
                routingKey: "order.failed",
                cancellationToken: token);

            await _rabbitChannel.BasicQosAsync(
                prefetchSize: 0,
                prefetchCount: 1,
                global: false,
                cancellationToken: token);

            _logger.LogInformation("Analytics Service connected to RabbitMQ. Listening on order.processed / order.failed.");
        }, ct);
    }

    private async Task StartConsumingAsync(CancellationToken ct)
    {
        if (_rabbitChannel == null) return;

        var consumer = new AsyncEventingBasicConsumer(_rabbitChannel);
        consumer.ReceivedAsync += async (_, ea) =>
        {
            try
            {
                await HandleEventAsync(ea, ct);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[Analytics Service] Hard error processing event. Routing to DLQ.");
                // Send to DLQ by calling BasicNack with requeue: false
                await _rabbitChannel!.BasicNackAsync(ea.DeliveryTag, multiple: false, requeue: false, ct);
            }
        };

        await _rabbitChannel.BasicConsumeAsync(
            queue: QueueName,
            autoAck: false,
            consumer: consumer,
            cancellationToken: ct);
    }

    private async Task HandleEventAsync(BasicDeliverEventArgs ea, CancellationToken ct)
    {
        var body = Encoding.UTF8.GetString(ea.Body.ToArray());
        var routingKey = ea.RoutingKey;
        var data = JsonSerializer.Deserialize<JsonElement>(body);

        var orderId = data.GetProperty("orderId").GetString()!;

        _logger.LogInformation("[Analytics Service] Received [{RoutingKey}] for order {OrderId}", routingKey, orderId);

        // 1. Idempotency Check: Verify if analytics have already been recorded for this order
        var idempotencyKey = $"processed:analytics:{orderId}";
        var isProcessed = await _resiliencePipeline.ExecuteAsync(async token => 
            await _redisDb!.KeyExistsAsync(idempotencyKey), ct);

        if (isProcessed)
        {
            _logger.LogWarning("[Analytics Service] Order {OrderId} has already been recorded in analytics. Skipping.", orderId);
            await _rabbitChannel!.BasicAckAsync(ea.DeliveryTag, multiple: false, ct);
            return;
        }

        // 2. Perform updates with Polly retry
        await _resiliencePipeline.ExecuteAsync(async token =>
        {
            // Increment total processed count
            await _redisDb!.StringIncrementAsync("metrics:processed_orders");

            if (routingKey == "order.processed")
            {
                // Increment successful orders
                await _redisDb.StringIncrementAsync("metrics:successful_orders");

                // Increment total revenue
                if (data.TryGetProperty("price", out var priceElement))
                {
                    var price = priceElement.GetDouble();
                    await _redisDb.StringIncrementAsync("metrics:total_revenue", price);
                }

                // Update sales leaderboard
                if (data.TryGetProperty("productId", out var productIdElement) &&
                    data.TryGetProperty("quantity", out var quantityElement))
                {
                    var productId = productIdElement.GetString()!;
                    var quantity = quantityElement.GetInt32();
                    await _redisDb.SortedSetIncrementAsync("sales:leaderboard", productId, quantity);
                    _logger.LogInformation("[Analytics Service] Leaderboard updated: {ProductId} += {Qty}", productId, quantity);
                }
            }
            else if (routingKey == "order.failed")
            {
                // Increment failed orders
                await _redisDb.StringIncrementAsync("metrics:failed_orders");
            }

            // Set idempotency key with 24 hours expiry
            await _redisDb.StringSetAsync(idempotencyKey, "true", TimeSpan.FromDays(1));
        }, ct);

        await _rabbitChannel!.BasicAckAsync(ea.DeliveryTag, multiple: false, ct);
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        if (_rabbitChannel != null) { await _rabbitChannel.CloseAsync(); _rabbitChannel.Dispose(); }
        if (_rabbitConnection != null) { await _rabbitConnection.CloseAsync(); _rabbitConnection.Dispose(); }
        _redisConnection?.Dispose();
        await base.StopAsync(cancellationToken);
    }
}

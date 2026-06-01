using System.Text;
using System.Text.Json;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using StackExchange.Redis;
using Polly;
using Polly.Retry;

namespace InventoryService.Worker.Workers;

/// <summary>
/// Background worker that consumes order.created messages from RabbitMQ,
/// performs idempotent atomic stock decrement in Redis, and publishes order.processed or order.failed.
/// Enhanced with Polly retries and DLQ setup.
/// </summary>
public class InventoryWorker : BackgroundService
{
    private readonly ILogger<InventoryWorker> _logger;
    private readonly IConfiguration _configuration;
    private IConnectionMultiplexer? _redisConnection;
    private IDatabase? _redisDb;
    private IConnection? _rabbitConnection;
    private IChannel? _rabbitChannel;
    private readonly ResiliencePipeline _resiliencePipeline;

    private const string ExchangeName = "microservices_orders";
    private const string QueueName = "inventory_queue";

    public InventoryWorker(ILogger<InventoryWorker> logger, IConfiguration configuration)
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
            _logger.LogInformation("Inventory Service connected to Redis.");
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

            await _rabbitChannel.QueueBindAsync(
                queue: QueueName,
                exchange: ExchangeName,
                routingKey: "order.created",
                cancellationToken: token);

            await _rabbitChannel.BasicQosAsync(
                prefetchSize: 0,
                prefetchCount: 1,
                global: false,
                cancellationToken: token);

            _logger.LogInformation("Inventory Service connected to RabbitMQ (DLQ configured) and listening on order.created.");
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
                await ProcessOrderAsync(ea, ct);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "[Inventory Service] Hard error processing order. Routing to DLQ.");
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

    private async Task ProcessOrderAsync(BasicDeliverEventArgs ea, CancellationToken ct)
    {
        var body = Encoding.UTF8.GetString(ea.Body.ToArray());
        var order = JsonSerializer.Deserialize<JsonElement>(body);

        var orderId = order.GetProperty("orderId").GetString()!;
        var productId = order.GetProperty("productId").GetString()!;
        var productName = order.GetProperty("productName").GetString()!;
        var quantity = order.GetProperty("quantity").GetInt32();
        var price = order.GetProperty("price").GetDouble();

        _logger.LogInformation("[Inventory Service] Processing order {OrderId}: {Qty}x {ProductId}", orderId, quantity, productId);

        // 1. Idempotency Check: Verify if order is already processed or failed
        var existingStatus = await _resiliencePipeline.ExecuteAsync(async token => 
            await _redisDb!.HashGetAsync($"order:{orderId}", "status"), ct);

        if (existingStatus.HasValue && existingStatus.ToString() != "PENDING")
        {
            _logger.LogWarning("[Inventory Service] Order {OrderId} has already been processed with status '{Status}'. Skipping.", orderId, existingStatus);
            await _rabbitChannel!.BasicAckAsync(ea.DeliveryTag, multiple: false, ct);
            return;
        }

        var productKey = $"inventory:{productId}";

        // 2. Perform Atomic Stock Decrement with Polly retry
        var newStock = await _resiliencePipeline.ExecuteAsync(async token => 
            await _redisDb!.HashIncrementAsync(productKey, "stock", -quantity), ct);

        if (newStock < 0)
        {
            // Out of stock: revert using Polly retry
            await _resiliencePipeline.ExecuteAsync(async token => 
                await _redisDb!.HashIncrementAsync(productKey, "stock", quantity), ct);
            
            _logger.LogWarning("[Inventory Service] Out of stock for order {OrderId}. Reverting.", orderId);

            // Update order status using Polly retry
            await _resiliencePipeline.ExecuteAsync(async token => 
                await _redisDb!.HashSetAsync($"order:{orderId}", [new HashEntry("status", "FAILED_OUT_OF_STOCK")]), ct);

            // Publish failure
            var failureEvent = new
            {
                orderId,
                productId,
                productName,
                quantity,
                status = "FAILED_OUT_OF_STOCK",
                reason = $"Insufficient stock for {productName} (Requested {quantity})",
                timestamp = DateTime.UtcNow.ToString("O")
            };

            await PublishAsync("order.failed", failureEvent, ct);
        }
        else
        {
            _logger.LogInformation("[Inventory Service] Stock deducted. New stock of {ProductId}: {NewStock}", productId, newStock);

            // Update order status using Polly retry
            await _resiliencePipeline.ExecuteAsync(async token => 
                await _redisDb!.HashSetAsync($"order:{orderId}", [new HashEntry("status", "PROCESSED")]), ct);

            // Publish success
            var successEvent = new
            {
                orderId,
                productId,
                productName,
                quantity,
                price,
                status = "PROCESSED",
                timestamp = DateTime.UtcNow.ToString("O")
            };

            await PublishAsync("order.processed", successEvent, ct);
        }

        await _rabbitChannel!.BasicAckAsync(ea.DeliveryTag, multiple: false, ct);
    }

    private async Task PublishAsync(string routingKey, object message, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(message, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        });

        var props = new BasicProperties { DeliveryMode = DeliveryModes.Persistent };

        await _resiliencePipeline.ExecuteAsync(async token =>
        {
            await _rabbitChannel!.BasicPublishAsync(
                exchange: ExchangeName,
                routingKey: routingKey,
                mandatory: false,
                basicProperties: props,
                body: Encoding.UTF8.GetBytes(json),
                cancellationToken: token);
        }, ct);

        _logger.LogInformation("Published [{RoutingKey}]", routingKey);
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        if (_rabbitChannel != null) { await _rabbitChannel.CloseAsync(); _rabbitChannel.Dispose(); }
        if (_rabbitConnection != null) { await _rabbitConnection.CloseAsync(); _rabbitConnection.Dispose(); }
        _redisConnection?.Dispose();
        await base.StopAsync(cancellationToken);
    }
}

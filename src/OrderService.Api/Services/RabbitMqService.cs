using System.Text;
using System.Text.Json;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;
using Polly;
using Polly.Retry;

namespace OrderService.Api.Services;

/// <summary>
/// Singleton service managing RabbitMQ connection, channel, exchange declaration,
/// publishing, and consumer setup, enhanced with Polly resilience and DLX/DLQ support.
/// </summary>
public class RabbitMqService : IAsyncDisposable
{
    private readonly ILogger<RabbitMqService> _logger;
    private readonly string _connectionString;
    private IConnection? _connection;
    private IChannel? _channel;
    private readonly ResiliencePipeline _connectionPipeline;

    public const string ExchangeName = "microservices_orders";

    public RabbitMqService(IConfiguration configuration, ILogger<RabbitMqService> logger)
    {
        _logger = logger;
        _connectionString = configuration.GetValue<string>("RabbitMQ:ConnectionString") ?? "amqp://guest:guest@localhost:5672";

        // Setup connection retry policy using Polly
        _connectionPipeline = new ResiliencePipelineBuilder()
            .AddRetry(new RetryStrategyOptions
            {
                ShouldHandle = new PredicateBuilder().Handle<Exception>(),
                BackoffType = DelayBackoffType.Exponential,
                UseJitter = true,
                MaxRetryAttempts = 5,
                Delay = TimeSpan.FromSeconds(2),
                OnRetry = args =>
                {
                    _logger.LogWarning("RabbitMQ connection attempt failed. Retry {RetryIndex}: {Message}", args.AttemptNumber, args.Outcome.Exception?.Message);
                    return default;
                }
            })
            .Build();
    }

    public bool IsConnected => _connection?.IsOpen == true && _channel?.IsOpen == true;

    public async Task ConnectAsync(CancellationToken cancellationToken = default)
    {
        var factory = new ConnectionFactory
        {
            Uri = new Uri(_connectionString),
            AutomaticRecoveryEnabled = true,
            NetworkRecoveryInterval = TimeSpan.FromSeconds(5)
        };

        await _connectionPipeline.ExecuteAsync(async ct =>
        {
            _connection = await factory.CreateConnectionAsync(ct);
            _channel = await _connection.CreateChannelAsync(cancellationToken: ct);

            // Declare main Topic Exchange
            await _channel.ExchangeDeclareAsync(
                exchange: ExchangeName,
                type: ExchangeType.Topic,
                durable: true,
                cancellationToken: ct);

            _logger.LogInformation("RabbitMQ connected and exchange '{Exchange}' declared.", ExchangeName);
        }, cancellationToken);
    }

    public async Task PublishAsync(string routingKey, object message, CancellationToken cancellationToken = default)
    {
        if (_channel == null) throw new InvalidOperationException("RabbitMQ channel is not initialized.");

        var publishPipeline = new ResiliencePipelineBuilder()
            .AddRetry(new RetryStrategyOptions
            {
                ShouldHandle = new PredicateBuilder().Handle<Exception>(),
                BackoffType = DelayBackoffType.Exponential,
                UseJitter = true,
                MaxRetryAttempts = 3,
                Delay = TimeSpan.FromSeconds(1)
            })
            .Build();

        await publishPipeline.ExecuteAsync(async ct =>
        {
            var json = JsonSerializer.Serialize(message, new JsonSerializerOptions
            {
                PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            });

            var body = Encoding.UTF8.GetBytes(json);
            var props = new BasicProperties { DeliveryMode = DeliveryModes.Persistent };

            await _channel.BasicPublishAsync(
                exchange: ExchangeName,
                routingKey: routingKey,
                mandatory: false,
                basicProperties: props,
                body: body,
                cancellationToken: ct);
        }, cancellationToken);

        _logger.LogInformation("Published message to [{RoutingKey}]", routingKey);
    }

    /// <summary>
    /// Sets up an exclusive queue bound to the given routing key pattern
    /// and invokes the callback on each received message.
    /// </summary>
    public async Task ConsumeAsync(string routingKeyPattern, Func<string, string, Task> onMessage, CancellationToken cancellationToken = default)
    {
        if (_channel == null) throw new InvalidOperationException("RabbitMQ channel is not initialized.");

        // Create exclusive, auto-delete queue for this consumer
        var queueDeclare = await _channel.QueueDeclareAsync(
            queue: "",
            durable: false,
            exclusive: true,
            autoDelete: true,
            cancellationToken: cancellationToken);

        await _channel.QueueBindAsync(
            queue: queueDeclare.QueueName,
            exchange: ExchangeName,
            routingKey: routingKeyPattern,
            cancellationToken: cancellationToken);

        var consumer = new AsyncEventingBasicConsumer(_channel);
        consumer.ReceivedAsync += async (_, ea) =>
        {
            var body = Encoding.UTF8.GetString(ea.Body.ToArray());
            var routingKey = ea.RoutingKey;

            try
            {
                await onMessage(routingKey, body);
                await _channel.BasicAckAsync(ea.DeliveryTag, multiple: false, cancellationToken);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error processing message from [{RoutingKey}]", routingKey);
                await _channel.BasicNackAsync(ea.DeliveryTag, multiple: false, requeue: true, cancellationToken);
            }
        };

        await _channel.BasicConsumeAsync(
            queue: queueDeclare.QueueName,
            autoAck: false,
            consumer: consumer,
            cancellationToken: cancellationToken);

        _logger.LogInformation("Consuming messages matching pattern '{Pattern}'", routingKeyPattern);
    }

    /// <summary>
    /// Sets up a durable named queue bound to given routing keys for worker-style consumption,
    /// complete with Dead Letter Exchange (DLX) and Dead Letter Queue (DLQ).
    /// </summary>
    public async Task ConsumeQueueAsync(string queueName, string[] routingKeys, Func<string, string, Task> onMessage, CancellationToken cancellationToken = default)
    {
        if (_channel == null) throw new InvalidOperationException("RabbitMQ channel is not initialized.");

        // Declare Dead Letter Exchange and Queue first
        var dlxName = ExchangeName + ".dlx";
        var dlqName = queueName + ".dlq";

        await _channel.ExchangeDeclareAsync(
            exchange: dlxName,
            type: ExchangeType.Direct,
            durable: true,
            cancellationToken: cancellationToken);

        await _channel.QueueDeclareAsync(
            queue: dlqName,
            durable: true,
            exclusive: false,
            autoDelete: false,
            cancellationToken: cancellationToken);

        await _channel.QueueBindAsync(
            queue: dlqName,
            exchange: dlxName,
            routingKey: "dead-letter",
            cancellationToken: cancellationToken);

        // Configure main queue with DLX parameters
        var arguments = new Dictionary<string, object?>
        {
            { "x-dead-letter-exchange", dlxName },
            { "x-dead-letter-routing-key", "dead-letter" }
        };

        await _channel.QueueDeclareAsync(
            queue: queueName,
            durable: true,
            exclusive: false,
            autoDelete: false,
            arguments: arguments,
            cancellationToken: cancellationToken);

        foreach (var routingKey in routingKeys)
        {
            await _channel.QueueBindAsync(
                queue: queueName,
                exchange: ExchangeName,
                routingKey: routingKey,
                cancellationToken: cancellationToken);
        }

        await _channel.BasicQosAsync(prefetchSize: 0, prefetchCount: 1, global: false, cancellationToken: cancellationToken);

        var consumer = new AsyncEventingBasicConsumer(_channel);
        consumer.ReceivedAsync += async (_, ea) =>
        {
            var body = Encoding.UTF8.GetString(ea.Body.ToArray());
            var routingKey = ea.RoutingKey;

            try
            {
                await onMessage(routingKey, body);
                await _channel.BasicAckAsync(ea.DeliveryTag, multiple: false, cancellationToken);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Error processing message from queue [{Queue}] key [{RoutingKey}]. Routing to DLQ.", queueName, routingKey);
                // Reject message WITHOUT requeueing so it routes to DLQ
                await _channel.BasicNackAsync(ea.DeliveryTag, multiple: false, requeue: false, cancellationToken);
            }
        };

        await _channel.BasicConsumeAsync(
            queue: queueName,
            autoAck: false,
            consumer: consumer,
            cancellationToken: cancellationToken);

        _logger.LogInformation("Worker consuming queue '{Queue}' (DLQ configured) with keys [{Keys}]", queueName, string.Join(", ", routingKeys));
    }

    public async ValueTask DisposeAsync()
    {
        if (_channel != null)
        {
            await _channel.CloseAsync();
            _channel.Dispose();
        }
        if (_connection != null)
        {
            await _connection.CloseAsync();
            _connection.Dispose();
        }
    }
}

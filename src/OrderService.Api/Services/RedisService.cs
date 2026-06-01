using StackExchange.Redis;
using OrderService.Api.Models;
using Polly;
using Polly.Retry;

namespace OrderService.Api.Services;

/// <summary>
/// Singleton service wrapping StackExchange.Redis IConnectionMultiplexer
/// with typed helper methods for hash and sorted set operations, enhanced with Polly resilience.
/// </summary>
public class RedisService : IDisposable
{
    private readonly IConnectionMultiplexer _connection;
    private readonly IDatabase _db;
    private readonly ILogger<RedisService> _logger;
    private readonly ResiliencePipeline _resiliencePipeline;

    public RedisService(IConfiguration configuration, ILogger<RedisService> logger)
    {
        _logger = logger;
        var connectionString = configuration.GetValue<string>("Redis:ConnectionString") ?? "localhost:6379";
        
        var options = ConfigurationOptions.Parse(connectionString);
        options.AbortOnConnectFail = false;
        options.ConnectRetry = 10;
        options.ConnectTimeout = 5000;

        _connection = ConnectionMultiplexer.Connect(options);
        _db = _connection.GetDatabase();

        // Configure Polly retry strategy for Redis exceptions and timeouts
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

        _logger.LogInformation("RedisService connected to {ConnectionString} with Polly resilience configured.", connectionString);
    }

    public IDatabase Database => _db;

    // ── Hash Operations ──

    public async Task HashSetAsync(string key, Dictionary<string, string> values)
    {
        var entries = values.Select(kv => new HashEntry(kv.Key, kv.Value)).ToArray();
        await _resiliencePipeline.ExecuteAsync(async ct => await _db.HashSetAsync(key, entries));
    }

    public async Task<Dictionary<string, string>> HashGetAllAsync(string key)
    {
        var entries = await _resiliencePipeline.ExecuteAsync(async ct => await _db.HashGetAllAsync(key));
        return entries.ToDictionary(e => e.Name.ToString(), e => e.Value.ToString());
    }

    public async Task<bool> KeyExistsAsync(string key)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.KeyExistsAsync(key));
    }

    public async Task<long> HashIncrementAsync(string key, string field, long value)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.HashIncrementAsync(key, field, value));
    }

    // ── String Operations ──

    public async Task<string?> StringGetAsync(string key)
    {
        var value = await _resiliencePipeline.ExecuteAsync(async ct => await _db.StringGetAsync(key));
        return value.HasValue ? value.ToString() : null;
    }

    public async Task StringSetAsync(string key, string value)
    {
        await _resiliencePipeline.ExecuteAsync(async ct => await _db.StringSetAsync(key, value));
    }

    public async Task<long> StringIncrementAsync(string key)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.StringIncrementAsync(key));
    }

    public async Task<double> StringIncrementAsync(string key, double value)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.StringIncrementAsync(key, value));
    }

    // ── Key Operations ──

    public async Task<string[]> GetKeysAsync(string pattern)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct =>
        {
            var server = _connection.GetServers().First();
            var keys = new List<string>();
            await foreach (var key in server.KeysAsync(pattern: pattern))
            {
                keys.Add(key.ToString());
            }
            return keys.ToArray();
        });
    }

    public async Task DeleteKeysAsync(string[] keys)
    {
        if (keys.Length == 0) return;
        var redisKeys = keys.Select(k => (RedisKey)k).ToArray();
        await _resiliencePipeline.ExecuteAsync(async ct => await _db.KeyDeleteAsync(redisKeys));
    }

    // ── Sorted Set Operations ──

    public async Task SortedSetAddAsync(string key, string member, double score)
    {
        await _resiliencePipeline.ExecuteAsync(async ct => await _db.SortedSetAddAsync(key, member, score));
    }

    public async Task<double> SortedSetIncrementAsync(string key, string member, double value)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.SortedSetIncrementAsync(key, member, value));
    }

    public async Task<SortedSetEntry[]> SortedSetRangeByRankWithScoresAsync(string key)
    {
        return await _resiliencePipeline.ExecuteAsync(async ct => await _db.SortedSetRangeByRankWithScoresAsync(key));
    }

    // ── Product Helpers ──

    public async Task<List<Product>> GetAllProductsAsync()
    {
        var keys = await GetKeysAsync("inventory:*");
        var products = new List<Product>();

        foreach (var key in keys)
        {
            var details = await HashGetAllAsync(key);
            products.Add(new Product
            {
                Id = details.GetValueOrDefault("id", ""),
                Name = details.GetValueOrDefault("name", ""),
                Stock = int.TryParse(details.GetValueOrDefault("stock", "0"), out var s) ? s : 0,
                Price = double.TryParse(details.GetValueOrDefault("price", "0"), out var p) ? p : 0
            });
        }

        return products.OrderBy(p => p.Id).ToList();
    }

    public void Dispose()
    {
        _connection?.Dispose();
    }
}

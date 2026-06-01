namespace OrderService.Api.Services;

/// <summary>
/// Seeds Redis with initial product inventory and zeroed metrics.
/// Equivalent to the Node.js seed.js script.
/// </summary>
public class SeedService
{
    private readonly RedisService _redis;
    private readonly ILogger<SeedService> _logger;

    public SeedService(RedisService redis, ILogger<SeedService> logger)
    {
        _redis = redis;
        _logger = logger;
    }

    public async Task SeedAsync()
    {
        _logger.LogInformation("Starting Redis seed...");

        // Clear previous simulation keys
        var inventoryKeys = await _redis.GetKeysAsync("inventory:*");
        var orderKeys = await _redis.GetKeysAsync("order:*");
        var metricKeys = await _redis.GetKeysAsync("metrics:*");
        var leaderboardKeys = await _redis.GetKeysAsync("sales:*");

        var allKeys = inventoryKeys.Concat(orderKeys).Concat(metricKeys).Concat(leaderboardKeys).ToArray();
        if (allKeys.Length > 0)
        {
            await _redis.DeleteKeysAsync(allKeys);
            _logger.LogInformation("Cleared {Count} existing keys.", allKeys.Length);
        }

        // Seed products
        var products = new Dictionary<string, (string Name, int Stock, double Price)>
        {
            ["LAPTOP"] = ("Premium Laptop", 10, 1299),
            ["PHONE"] = ("Smart Phone X", 20, 799),
            ["TABLET"] = ("Pro Tablet 11", 15, 499),
            ["WATCH"] = ("Fitness Smartwatch", 30, 199),
            ["HEADPHONES"] = ("Noise-Cancelling Headphones", 25, 149),
        };

        foreach (var (id, details) in products)
        {
            await _redis.HashSetAsync($"inventory:{id}", new Dictionary<string, string>
            {
                ["id"] = id,
                ["name"] = details.Name,
                ["stock"] = details.Stock.ToString(),
                ["price"] = details.Price.ToString()
            });
            _logger.LogInformation("Seeded inventory:{Id} - {Name} (Stock: {Stock})", id, details.Name, details.Stock);
        }

        // Initialize metrics
        await _redis.StringSetAsync("metrics:total_orders", "0");
        await _redis.StringSetAsync("metrics:processed_orders", "0");
        await _redis.StringSetAsync("metrics:successful_orders", "0");
        await _redis.StringSetAsync("metrics:failed_orders", "0");
        await _redis.StringSetAsync("metrics:total_revenue", "0");

        // Initialize leaderboard with zero sales
        foreach (var id in products.Keys)
        {
            await _redis.SortedSetAddAsync("sales:leaderboard", id, 0);
        }

        _logger.LogInformation("Seeding complete! Redis is ready.");
    }

    public async Task SeedIfEmptyAsync()
    {
        var keys = await _redis.GetKeysAsync("inventory:*");
        if (keys.Length == 0)
        {
            _logger.LogInformation("No inventory found. Seeding Redis...");
            await SeedAsync();
        }
    }
}

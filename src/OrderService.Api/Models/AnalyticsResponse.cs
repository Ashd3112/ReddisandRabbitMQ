namespace OrderService.Api.Models;

public class AnalyticsResponse
{
    public MetricsData Metrics { get; set; } = new();
    public List<LeaderboardEntry> Leaderboard { get; set; } = new();
}

public class MetricsData
{
    public int TotalOrders { get; set; }
    public int ProcessedOrders { get; set; }
    public int SuccessfulOrders { get; set; }
    public int FailedOrders { get; set; }
    public double TotalRevenue { get; set; }
}

public class LeaderboardEntry
{
    public string ProductId { get; set; } = string.Empty;
    public double UnitsSold { get; set; }
}

public class InventoryUpdateRequest
{
    public int? Stock { get; set; }
    public double? Price { get; set; }
}

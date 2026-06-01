namespace OrderService.Api.Models;

public class OrderData
{
    public string Id { get; set; } = string.Empty;
    public string ProductId { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public string Quantity { get; set; } = "0";
    public string Price { get; set; } = "0";
    public string Status { get; set; } = "PENDING";
    public string Timestamp { get; set; } = string.Empty;
}

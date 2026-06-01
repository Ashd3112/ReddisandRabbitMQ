using Microsoft.AspNetCore.Mvc;
using OrderService.Api.Models;
using OrderService.Api.Services;

namespace OrderService.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class OrdersController : ControllerBase
{
    private readonly RedisService _redis;
    private readonly RabbitMqService _rabbitMq;
    private readonly ILogger<OrdersController> _logger;

    public OrdersController(RedisService redis, RabbitMqService rabbitMq, ILogger<OrdersController> logger)
    {
        _redis = redis;
        _rabbitMq = rabbitMq;
        _logger = logger;
    }

    /// <summary>
    /// POST /api/orders — Create a new order and publish to RabbitMQ.
    /// </summary>
    [HttpPost]
    public async Task<IActionResult> CreateOrder([FromBody] OrderRequest request)
    {
        if (!ModelState.IsValid)
        {
            return BadRequest(ModelState);
        }

        try
        {
            // 1. Fetch product details from Redis
            var productKey = $"inventory:{request.ProductId}";
            var productExists = await _redis.KeyExistsAsync(productKey);
            if (!productExists)
            {
                return NotFound(new { error = $"Product {request.ProductId} not found." });
            }

            var product = await _redis.HashGetAllAsync(productKey);
            var unitPrice = double.Parse(product["price"]);
            var totalPrice = unitPrice * request.Quantity;
            var orderId = Guid.NewGuid().ToString();

            // 2. Cache Order Status as PENDING in Redis
            var orderData = new Dictionary<string, string>
            {
                ["id"] = orderId,
                ["productId"] = request.ProductId,
                ["productName"] = product["name"],
                ["quantity"] = request.Quantity.ToString(),
                ["price"] = totalPrice.ToString("F2"),
                ["status"] = "PENDING",
                ["timestamp"] = DateTime.UtcNow.ToString("O")
            };

            await _redis.HashSetAsync($"order:{orderId}", orderData);

            // 3. Increment total orders metric
            await _redis.StringIncrementAsync("metrics:total_orders");

            // 4. Publish order.created event to RabbitMQ
            var message = new
            {
                orderId,
                productId = request.ProductId,
                productName = product["name"],
                quantity = request.Quantity,
                price = totalPrice,
                timestamp = orderData["timestamp"]
            };

            await _rabbitMq.PublishAsync("order.created", message);

            _logger.LogInformation("[Order Service] Created order {OrderId} for {Qty}x {ProductId}. Event published.",
                orderId, request.Quantity, request.ProductId);

            return StatusCode(202, new
            {
                message = "Order created and pending processing.",
                order = orderData
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error creating order");
            return StatusCode(500, new { error = "Failed to process order creation." });
        }
    }

    /// <summary>
    /// <summary>
    /// GET /api/orders — Fetch all recent orders from Redis.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> GetAllOrders()
    {
        try
        {
            var keys = await _redis.GetKeysAsync("order:*");
            var orders = new List<Dictionary<string, string>>();

            foreach (var key in keys)
            {
                var order = await _redis.HashGetAllAsync(key);
                orders.Add(order);
            }

            var sortedOrders = orders
                .OrderByDescending(o => o.GetValueOrDefault("timestamp", ""))
                .ToList();

            return Ok(sortedOrders);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching all orders");
            return StatusCode(500, new { error = "Failed to fetch orders." });
        }
    }

    /// <summary>
    /// GET /api/orders/{id} — Fetch single order status.
    /// </summary>
    [HttpGet("{id}")]
    public async Task<IActionResult> GetOrder(string id)
    {
        try
        {
            var orderExists = await _redis.KeyExistsAsync($"order:{id}");
            if (!orderExists)
            {
                return NotFound(new { error = $"Order {id} not found." });
            }

            var order = await _redis.HashGetAllAsync($"order:{id}");
            return Ok(order);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching order status");
            return StatusCode(500, new { error = "Failed to fetch order." });
        }
    }
}

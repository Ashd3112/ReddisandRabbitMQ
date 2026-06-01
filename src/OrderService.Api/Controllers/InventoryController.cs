using Microsoft.AspNetCore.Mvc;
using OrderService.Api.Middleware;
using OrderService.Api.Models;
using OrderService.Api.Services;

namespace OrderService.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class InventoryController : ControllerBase
{
    private readonly RedisService _redis;
    private readonly SseService _sse;
    private readonly ILogger<InventoryController> _logger;

    public InventoryController(RedisService redis, SseService sse, ILogger<InventoryController> logger)
    {
        _redis = redis;
        _sse = sse;
        _logger = logger;
    }

    /// <summary>
    /// GET /api/inventory — Get all inventory items.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> GetAll()
    {
        try
        {
            var products = await _redis.GetAllProductsAsync();
            return Ok(products);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching inventory");
            return StatusCode(500, new { error = "Failed to fetch inventory from Redis." });
        }
    }

    /// <summary>
    /// PUT /api/inventory/{id} — Update product stock/price (Manager & Admin only).
    /// </summary>
    [HttpPut("{id}")]
    [RoleAuthorize("admin", "manager")]
    public async Task<IActionResult> UpdateProduct(string id, [FromBody] InventoryUpdateRequest request)
    {
        if (request.Stock == null && request.Price == null)
        {
            return BadRequest(new { error = "Please provide stock or price to update." });
        }

        try
        {
            var productKey = $"inventory:{id}";
            var productExists = await _redis.KeyExistsAsync(productKey);
            if (!productExists)
            {
                return NotFound(new { error = $"Product {id} not found." });
            }

            if (request.Stock.HasValue && request.Stock.Value < 0)
            {
                return BadRequest(new { error = "Stock cannot be negative." });
            }
            if (request.Price.HasValue && request.Price.Value < 0)
            {
                return BadRequest(new { error = "Price cannot be negative." });
            }

            var updates = new Dictionary<string, string>();
            if (request.Stock.HasValue)
                updates["stock"] = request.Stock.Value.ToString();
            if (request.Price.HasValue)
                updates["price"] = request.Price.Value.ToString();

            await _redis.HashSetAsync(productKey, updates);
            var updatedProduct = await _redis.HashGetAllAsync(productKey);

            // Broadcast the update via SSE
            await _sse.BroadcastAsync(new
            {
                @event = "inventory.updated",
                data = new
                {
                    id,
                    name = updatedProduct.GetValueOrDefault("name", ""),
                    stock = int.Parse(updatedProduct.GetValueOrDefault("stock", "0")),
                    price = double.Parse(updatedProduct.GetValueOrDefault("price", "0"))
                }
            });

            var userRole = Request.Headers["X-User-Role"].FirstOrDefault();
            _logger.LogInformation("[Order Service] Product {ProductId} updated by role {Role}", id, userRole);

            return Ok(new
            {
                message = "Product updated successfully.",
                product = new
                {
                    id,
                    name = updatedProduct.GetValueOrDefault("name", ""),
                    stock = int.Parse(updatedProduct.GetValueOrDefault("stock", "0")),
                    price = double.Parse(updatedProduct.GetValueOrDefault("price", "0"))
                }
            });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error updating product");
            return StatusCode(500, new { error = "Failed to update product in Redis." });
        }
    }
}

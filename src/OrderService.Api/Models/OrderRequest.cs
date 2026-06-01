using System.ComponentModel.DataAnnotations;

namespace OrderService.Api.Models;

public class OrderRequest
{
    [Required(ErrorMessage = "ProductId is required.")]
    public string ProductId { get; set; } = string.Empty;

    [Range(1, int.MaxValue, ErrorMessage = "Quantity must be at least 1.")]
    public int Quantity { get; set; }
}

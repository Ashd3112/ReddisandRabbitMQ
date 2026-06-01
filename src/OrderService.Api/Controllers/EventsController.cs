using Microsoft.AspNetCore.Mvc;
using OrderService.Api.Services;

namespace OrderService.Api.Controllers;

[ApiController]
[Route("api/[controller]")]
public class EventsController : ControllerBase
{
    private readonly SseService _sse;
    private readonly ILogger<EventsController> _logger;

    public EventsController(SseService sse, ILogger<EventsController> logger)
    {
        _sse = sse;
        _logger = logger;
    }

    /// <summary>
    /// GET /api/events — Server-Sent Events endpoint for real-time updates.
    /// </summary>
    [HttpGet]
    public async Task Get(CancellationToken cancellationToken)
    {
        Response.Headers["Content-Type"] = "text/event-stream";
        Response.Headers["Cache-Control"] = "no-cache";
        Response.Headers["Connection"] = "keep-alive";

        var clientId = _sse.AddClient(Response);

        // Send initial connection message
        var connectMsg = System.Text.Json.JsonSerializer.Serialize(new
        {
            @event = "connected",
            timestamp = DateTime.UtcNow.ToString("O")
        });
        await Response.WriteAsync($"data: {connectMsg}\n\n", cancellationToken);
        await Response.Body.FlushAsync(cancellationToken);

        // Keep the connection alive until the client disconnects
        try
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            // Client disconnected
        }
        finally
        {
            _sse.RemoveClient(clientId);
        }
    }
}

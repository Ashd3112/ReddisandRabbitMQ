using System.Collections.Concurrent;

namespace OrderService.Api.Services;

/// <summary>
/// Manages Server-Sent Events clients and broadcasts data to all connected clients.
/// </summary>
public class SseService
{
    private readonly ConcurrentDictionary<string, SseClient> _clients = new();
    private readonly ILogger<SseService> _logger;

    public SseService(ILogger<SseService> logger)
    {
        _logger = logger;
    }

    public int ClientCount => _clients.Count;

    public string AddClient(HttpResponse response)
    {
        var clientId = Guid.NewGuid().ToString("N");
        var client = new SseClient(clientId, response);
        _clients.TryAdd(clientId, client);
        _logger.LogInformation("SSE Client connected: {ClientId}. Total clients: {Count}", clientId, _clients.Count);
        return clientId;
    }

    public void RemoveClient(string clientId)
    {
        _clients.TryRemove(clientId, out _);
        _logger.LogInformation("SSE Client disconnected: {ClientId}. Total clients: {Count}", clientId, _clients.Count);
    }

    public async Task BroadcastAsync(object data)
    {
        var json = System.Text.Json.JsonSerializer.Serialize(data, new System.Text.Json.JsonSerializerOptions
        {
            PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase
        });

        var message = $"data: {json}\n\n";
        var deadClients = new List<string>();

        foreach (var (id, client) in _clients)
        {
            try
            {
                await client.Response.WriteAsync(message);
                await client.Response.Body.FlushAsync();
            }
            catch
            {
                deadClients.Add(id);
            }
        }

        foreach (var id in deadClients)
        {
            RemoveClient(id);
        }
    }

    private record SseClient(string Id, HttpResponse Response);
}

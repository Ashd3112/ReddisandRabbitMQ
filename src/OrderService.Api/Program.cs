using OrderService.Api;
using OrderService.Api.Services;

var builder = WebApplication.CreateBuilder(args);

// Configure Kestrel to listen on port 5000
builder.WebHost.ConfigureKestrel(options =>
{
    options.ListenAnyIP(5000);
});

// Add controllers
builder.Services.AddControllers()
    .AddJsonOptions(opts =>
    {
        opts.JsonSerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase;
    });

// Add CORS for React dashboard (Vite dev server)
builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins("http://localhost:5173", "http://localhost:3000")
              .AllowAnyHeader()
              .AllowAnyMethod();
    });
});

// Register services as singletons
builder.Services.AddSingleton<RedisService>();
builder.Services.AddSingleton<RabbitMqService>();
builder.Services.AddSingleton<SseService>();
builder.Services.AddSingleton<SeedService>();

// Register Exception Handler and ProblemDetails
builder.Services.AddExceptionHandler<OrderService.Api.Middleware.GlobalExceptionHandler>();
builder.Services.AddProblemDetails();

// Register Health Checks
builder.Services.AddHealthChecks()
    .AddCheck<RedisHealthCheck>("Redis")
    .AddCheck<RabbitMqHealthCheck>("RabbitMQ");

// Register the hosted service that connects RabbitMQ and relays events to SSE
builder.Services.AddHostedService<RabbitMqConsumerHostedService>();

// OpenAPI (Swagger)
builder.Services.AddOpenApi();

var app = builder.Build();

// Configure the HTTP request pipeline
app.UseExceptionHandler();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.UseCors();
app.MapHealthChecks("/health");
app.MapControllers();

Console.WriteLine("Order Service API starting on http://localhost:5000");
app.Run();

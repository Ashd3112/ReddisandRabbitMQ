using AnalyticsService.Worker.Workers;

var builder = Host.CreateApplicationBuilder(args);

builder.Services.AddHostedService<AnalyticsWorker>();

var host = builder.Build();

Console.WriteLine("Analytics Service Worker starting...");
host.Run();

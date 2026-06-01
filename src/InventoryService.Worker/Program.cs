using InventoryService.Worker.Workers;

var builder = Host.CreateApplicationBuilder(args);

builder.Services.AddHostedService<InventoryWorker>();

var host = builder.Build();

Console.WriteLine("Inventory Service Worker starting...");
host.Run();

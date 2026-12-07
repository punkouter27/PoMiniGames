using Azure.Core;
using Azure.Data.Tables;
using Azure.Identity;
using Azure.Storage.Blobs;
using PoMiniGames.Domain.Abstractions;
using PoMiniGames.Infrastructure.HealthChecks;
using PoMiniGames.Infrastructure.Services;
using PoMiniGames.Infrastructure.Storage;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace PoMiniGames.Infrastructure;

/// <summary>
/// Registers Azure Storage services and the associated health checks.
/// </summary>
/// <remarks>
/// <para>
/// Both <see cref="StorageService"/> and per-game repositories resolve the single
/// <see cref="TableServiceClient"/> and <see cref="BlobServiceClient"/> registered here.
/// Development and Production always connect to real Azure Storage (via connection string,
/// endpoint, or account name with <see cref="AzureCliCredential"/> in Development and
/// <see cref="DefaultAzureCredential"/> in Production). Local storage emulators
/// (<c>UseDevelopmentStorage=true</c>, <c>devstoreaccount1</c>, loopback endpoints) are
/// unconditionally refused. Only the hermetic <c>Test</c> environment falls back to
/// in-memory storage clients when no cloud storage is configured.
/// </para>
/// </remarks>
internal static class StorageExtensions
{
    private static readonly string[] CriticalTags = ["critical"];
    private static readonly string[] OptionalTags = ["optional"];
    /// <summary>Each storage health check gets this long; a hung check reads as failed instead of holding /health.</summary>
    internal static readonly TimeSpan HealthCheckTimeout = TimeSpan.FromSeconds(5);

    /// <summary>True when a connection string or URI targets a local storage emulator.</summary>
    public static bool IsLocalEmulator(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return false;
        return value.Contains("UseDevelopmentStorage=true", StringComparison.OrdinalIgnoreCase)
            || value.Contains("devstoreaccount1", StringComparison.OrdinalIgnoreCase)
            || value.Contains("127.0.0.1", StringComparison.OrdinalIgnoreCase)
            || value.Contains("localhost", StringComparison.OrdinalIgnoreCase)
            || value.Contains("[::1]", StringComparison.OrdinalIgnoreCase);
    }

    internal static void ThrowIfLocalEmulator(string? value, string settingName)
    {
        if (IsLocalEmulator(value))
        {
            throw new InvalidOperationException(
                $"Refusing local storage emulator for '{settingName}': configure real Azure Storage " +
                "(local storage emulators are not supported).");
        }
    }

    public static IServiceCollection AddPoMiniGamesStorage(this IServiceCollection services, IConfiguration configuration)
    {
        _ = configuration;
        services.AddSingleton(sp =>
        {
            var (connectionString, endpoint, accountName) = TableSettings(sp);
            return ResolveTableServiceClient(connectionString, endpoint, accountName, sp.GetService<IHostEnvironment>());
        });
        services.AddSingleton(sp =>
        {
            var config = sp.GetRequiredService<IConfiguration>();
            var (connectionString, endpoint, accountName) = TableSettings(sp);
            var blobConnectionString = config["PoMiniGames:Storage:BlobService:ConnectionString"]
                ?? config["PoMiniGames:Storage:TableService:BlobConnectionString"];
            var blobEndpoint = config["PoMiniGames:Storage:BlobService:Endpoint"]
                ?? config["PoMiniGames:Storage:TableService:BlobEndpoint"];
            return ResolveBlobServiceClient(
                string.IsNullOrWhiteSpace(blobConnectionString) ? connectionString : blobConnectionString,
                blobEndpoint,
                accountName,
                sp.GetService<IHostEnvironment>());
        });

        // Every dependency (TableServiceClient, ILogger)
        // resolves from the container so all slices share the same TableServiceClient instance.
        services.AddSingleton(sp => new StorageService(
            sp.GetRequiredService<TableServiceClient>(),
            sp.GetRequiredService<ILogger<StorageService>>()));
        services.AddSingleton<IStorageService>(sp => sp.GetRequiredService<StorageService>());

        services.AddHealthChecks()
            .AddCheck<StorageHealthCheck>(
                "Storage",
                // Degraded, not Unhealthy: storage failure means leaderboards/scores are
                // skipped, but the rest of the app keeps serving requests.
                failureStatus: HealthStatus.Degraded,
                tags: CriticalTags,
                timeout: HealthCheckTimeout)
            .AddCheck<AzureTableStorageHealthCheck>(
                "AzureTableStorage",
                failureStatus: HealthStatus.Degraded,
                tags: OptionalTags,
                timeout: HealthCheckTimeout);

        return services;
    }

    private static (string? ConnectionString, string? Endpoint, string? AccountName) TableSettings(IServiceProvider sp)
    {
        var section = sp.GetRequiredService<IConfiguration>().GetSection("PoMiniGames:Storage:TableService");
        return (section["ConnectionString"], section["Endpoint"], section["AccountName"]);
    }

    internal static TableServiceClient ResolveTableServiceClient(
        string? connectionString,
        string? endpoint,
        string? accountName,
        IHostEnvironment? environment)
    {
        ThrowIfLocalEmulator(connectionString, "PoMiniGames:Storage:TableService:ConnectionString");
        ThrowIfLocalEmulator(endpoint, "PoMiniGames:Storage:TableService:Endpoint");

        var options = new TableClientOptions
        {
            Retry = { MaxRetries = 0, NetworkTimeout = TimeSpan.FromSeconds(2) },
        };

        if (!string.IsNullOrWhiteSpace(connectionString))
        {
            return new TableServiceClient(connectionString, options);
        }

        if (!string.IsNullOrWhiteSpace(endpoint) || !string.IsNullOrWhiteSpace(accountName))
        {
            var serviceUri = !string.IsNullOrWhiteSpace(endpoint)
                ? new Uri(endpoint!)
                : new Uri($"https://{accountName}.table.core.windows.net");
            return new TableServiceClient(serviceUri, StorageCredential(environment), options);
        }

        if (environment?.IsEnvironment("Test") == true)
        {
            return new TestInMemoryTableServiceClient();
        }

        throw new InvalidOperationException(
            "No Azure Table Storage configured. Set PoMiniGames:Storage:TableService "
            + "ConnectionString, Endpoint, or AccountName to a real Azure Storage account.");
    }

    internal static BlobServiceClient ResolveBlobServiceClient(
        string? connectionString,
        string? blobEndpoint,
        string? accountName,
        IHostEnvironment? environment)
    {
        ThrowIfLocalEmulator(connectionString, "PoMiniGames:Storage:BlobService:ConnectionString");
        ThrowIfLocalEmulator(blobEndpoint, "PoMiniGames:Storage:BlobService:Endpoint");

        var options = new BlobClientOptions
        {
            Retry = { MaxRetries = 0, NetworkTimeout = TimeSpan.FromSeconds(2) },
        };

        if (!string.IsNullOrWhiteSpace(connectionString))
        {
            return new BlobServiceClient(connectionString, options);
        }

        if (!string.IsNullOrWhiteSpace(blobEndpoint) || !string.IsNullOrWhiteSpace(accountName))
        {
            var blobUri = !string.IsNullOrWhiteSpace(blobEndpoint)
                ? new Uri(blobEndpoint!)
                : new Uri($"https://{accountName}.blob.core.windows.net");
            return new BlobServiceClient(blobUri, StorageCredential(environment), options);
        }

        if (environment?.IsEnvironment("Test") == true)
        {
            return new TestInMemoryBlobServiceClient();
        }

        throw new InvalidOperationException(
            "No Azure Blob Storage configured. Set PoMiniGames:Storage:TableService:AccountName "
            + "or PoMiniGames:Storage:BlobService:ConnectionString to a real Azure Storage account.");
    }

    private static TokenCredential StorageCredential(IHostEnvironment? environment) =>
        environment?.IsDevelopment() == true
            ? new AzureCliCredential(new AzureCliCredentialOptions { ProcessTimeout = TimeSpan.FromSeconds(10) })
            : new DefaultAzureCredential(new DefaultAzureCredentialOptions { Retry = { MaxRetries = 1, NetworkTimeout = TimeSpan.FromSeconds(3) } });
}

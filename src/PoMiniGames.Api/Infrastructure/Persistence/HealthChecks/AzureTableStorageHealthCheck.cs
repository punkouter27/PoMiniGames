using Azure.Data.Tables;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace PoMiniGames.Infrastructure.HealthChecks;

/// <summary>
/// Health check for Azure Table Storage. Rejects local emulator endpoints and uses a short
/// timeout so the health endpoint responds quickly when storage is unreachable.
/// </summary>
public sealed class AzureTableStorageHealthCheck : IHealthCheck
{
    private readonly IConfiguration _configuration;
    private readonly TableServiceClient _tableServiceClient;
    private static readonly TimeSpan s_timeout = TimeSpan.FromSeconds(2);

    public AzureTableStorageHealthCheck(IConfiguration configuration, TableServiceClient tableServiceClient)
    {
        _configuration = configuration;
        _tableServiceClient = tableServiceClient;
    }

    public async Task<HealthCheckResult> CheckHealthAsync(
        HealthCheckContext context,
        CancellationToken cancellationToken = default)
    {
        var connectionString = _configuration["PoMiniGames:Storage:TableService:ConnectionString"];
        var endpoint = _configuration["PoMiniGames:Storage:TableService:Endpoint"];

        if (StorageExtensions.IsLocalEmulator(connectionString) || StorageExtensions.IsLocalEmulator(endpoint))
        {
            return HealthCheckResult.Unhealthy("Local storage emulators are not supported; configure real Azure Table Storage.");
        }

        try
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeoutCts.CancelAfter(s_timeout);

            await _tableServiceClient.GetPropertiesAsync(timeoutCts.Token);

            return HealthCheckResult.Healthy("Table storage is reachable.");
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return HealthCheckResult.Degraded("Table storage timed out.");
        }
        catch (Exception ex)
        {
            return HealthCheckResult.Degraded("Table storage is unavailable.", ex);
        }
    }
}

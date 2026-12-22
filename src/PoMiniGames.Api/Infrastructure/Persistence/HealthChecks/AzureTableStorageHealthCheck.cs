using Azure;
using Azure.Data.Tables;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace PoMiniGames.Infrastructure.HealthChecks;

/// <summary>
/// Health check for Azure Table Storage. Rejects local emulator endpoints, verifies
/// data-plane read permission (so ARM Owner alone cannot mask 403s), and uses a short
/// timeout so the health endpoint responds quickly when storage is unreachable.
/// </summary>
public sealed class AzureTableStorageHealthCheck : IHealthCheck
{
    private readonly IConfiguration _configuration;
    private readonly TableServiceClient _tableServiceClient;
    private const string ProbeTableName = "PlayerStats";
    private static readonly string[] s_probeSelect = ["RowKey"];
    private static readonly TimeSpan s_timeout = TimeSpan.FromSeconds(3);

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

            // Verify data-plane read permission (ARM Owner alone passes GetPropertiesAsync
            // but receives 403 AuthorizationPermissionMismatch on table entity operations).
            var probeTable = _tableServiceClient.GetTableClient(ProbeTableName);
            await probeTable.GetEntityIfExistsAsync<TableEntity>(
                partitionKey: "__diag__",
                rowKey: "__probe__",
                select: s_probeSelect,
                cancellationToken: timeoutCts.Token);

            return HealthCheckResult.Healthy("Table storage is reachable.");
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return HealthCheckResult.Degraded("Table storage timed out.");
        }
        catch (RequestFailedException ex) when (ex.Status is 401 or 403)
        {
            return HealthCheckResult.Degraded(
                $"Table storage denied data-plane access ({ex.Status} {ex.ErrorCode}); ensure Storage Table Data Contributor is assigned.",
                ex);
        }
        catch (Exception ex)
        {
            return HealthCheckResult.Degraded("Table storage is unavailable.", ex);
        }
    }
}

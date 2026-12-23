using Azure.Data.Tables;
using Azure.Storage.Blobs;
using Microsoft.Extensions.Logging;

namespace PoMiniGames.Infrastructure;

/// <summary>
/// Eager, idempotent initialization of the Azure Storage tables and blob containers used by
/// the games consolidated into PoMiniGames. Runs at host startup alongside
/// <see cref="PoMiniGames.Infrastructure.Services.StorageService.Initialize"/>.
/// </summary>
/// <remarks>
/// Pattern: Lazy Singleton (table-only here) + Idempotent Bootstrap. A missing table is the
/// single most common reason for a 500 in a freshly provisioned environment; we ensure
/// everything in one place rather than scattering <c>CreateIfNotExistsAsync</c> calls.
/// Best-effort: a failure logs a warning and lets the app continue. Real failures surface
/// at first use via the existing <c>Table(...)</c> lazy path in
/// <see cref="PoMiniGames.Infrastructure.Services.StorageService"/>.
/// </remarks>
public sealed class StorageInitializer
{
    /// <summary>Tables used by the consolidated games.</summary>
    public static readonly string[] AdditionalTables =
    [
        "PoFunQuizPlayers",
        // PoEcosystem cloud slots + the public gallery index. Name must match
        // EcosystemWorldStore.TableName.
        "PoEcosystemWorlds",
        // Server-timed race results kept past a recycle. Name must match
        // VerifiedResultStore.TableName.
        "VerifiedResults",
        // Connect Five online Elo (server-scored). Name must match ConnectFiveOnlineEloStore.TableName.
        "ConnectFiveOnlineElo",
    ];

    /// <summary>Blob containers used by the consolidated games.</summary>
    public static readonly string[] AdditionalBlobContainers =
    [
        // PoEcosystem world snapshots (gzip'd JSON, one blob per slot). Name must match
        // EcosystemWorldStore.ContainerName.
        "poecosystem-worlds",
        // PoMarbleRace verified world-record ghost replays.
        "pomarblerace-ghosts",
    ];

    private readonly TableServiceClient _tableServiceClient;
    private readonly BlobServiceClient? _blobServiceClient;
    private readonly ILogger<StorageInitializer> _logger;

    public StorageInitializer(
        TableServiceClient tableServiceClient,
        BlobServiceClient? blobServiceClient,
        ILogger<StorageInitializer> logger)
    {
        _tableServiceClient = tableServiceClient;
        _blobServiceClient = blobServiceClient;
        _logger = logger;
    }

    /// <summary>
    /// Eagerly create every consolidated-game table and blob container. Idempotent —
    /// safe to call on every startup.
    /// </summary>
    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        foreach (var table in AdditionalTables)
        {
            try
            {
                var client = _tableServiceClient.GetTableClient(table);
                await client.CreateIfNotExistsAsync(cancellationToken);
                _logger.LogInformation("Storage table ensured: {Table}", table);
            }
            catch (Exception ex)
            {
                // Best-effort: log and continue. The lazy path in StorageService will retry
                // on first real use.
                _logger.LogWarning(ex, "Failed to ensure storage table {Table}; will retry lazily on first use", table);
            }
        }

        if (_blobServiceClient is not null)
        {
            foreach (var container in AdditionalBlobContainers)
            {
                try
                {
                    var client = _blobServiceClient.GetBlobContainerClient(container);
                    await client.CreateIfNotExistsAsync(cancellationToken: cancellationToken);
                    _logger.LogInformation("Storage blob container ensured: {Container}", container);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to ensure blob container {Container}; will retry lazily on first use", container);
                }
            }
        }
    }
}

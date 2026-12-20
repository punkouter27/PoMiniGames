using System.Security.Cryptography;
using System.Text;
using Azure;
using Azure.Data.Tables;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.PoBrawl;

/// <summary>
/// Table <c>PoBrawlProgress</c>: one row per player (partition <c>p</c>, RowKey = a hash of the claim
/// id, the raw id kept in <c>UserId</c> for the account export/erase). Degrades like every store
/// here: a read failure is "nothing saved", a write failure is null — never an in-memory stand-in.
/// </summary>
/// <remarks>
/// A save MERGES rather than overwrites (<see cref="PoBrawlProgressDto.Merge"/>, the rule the
/// browser uses too). The merge runs under the row's ETag and retries a lost race.
/// </remarks>
public sealed class PoBrawlProgressStore(TableServiceClient tables, ILogger<PoBrawlProgressStore> logger)
{
    public const string TableName = "PoBrawlProgress";
    private const string Partition = "p";

    private readonly TableClient _table = tables.GetTableClient(TableName);
    private int _ensured;
    private long _unavailableUntilMs;

    private static readonly int[] RetryDelaysMs = [25, 75, 200];

    private bool IsCircuitOpen() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() < Volatile.Read(ref _unavailableUntilMs);

    private void TripCircuit() =>
        Volatile.Write(ref _unavailableUntilMs, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 30_000);

    public async Task<PoBrawlProgressDto?> GetAsync(string userId, CancellationToken ct)
    {
        if (IsCircuitOpen()) return null;
        try
        {
            await EnsureAsync(ct);
            var row = await _table.GetEntityIfExistsAsync<TableEntity>(Partition, KeyFor(userId), cancellationToken: ct);
            return row.HasValue ? ToDto(row.Value!) : null;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            TripCircuit();
            logger.LogWarning(ex, "PoBrawl progress read failed");
            return null;
        }
    }

    public async Task<PoBrawlProgressDto?> SaveAsync(string userId, PoBrawlProgressDto incoming, CancellationToken ct)
    {
        if (IsCircuitOpen()) return null;
        try
        {
            await EnsureAsync(ct);
            var key = KeyFor(userId);
            for (var attempt = 0; attempt < 4; attempt++)
            {
                var existing = await _table.GetEntityIfExistsAsync<TableEntity>(Partition, key, cancellationToken: ct);
                var current = existing.HasValue ? ToDto(existing.Value!) : null;
                var merged = PoBrawlProgressDto.Merge(current, incoming);
                var entity = new TableEntity(Partition, key)
                {
                    ["UserId"] = userId,
                    ["Rung"] = merged.Rung,
                    ["BestKoSeconds"] = merged.BestKoSeconds,
                    ["Clears"] = merged.Clears,
                    ["UpdatedAtUnixMs"] = merged.UpdatedAtUnixMs,
                    ["Feats"] = merged.Feats is { Length: > 0 } ? string.Join(',', merged.Feats) : string.Empty,
                };
                try
                {
                    if (existing.HasValue) await _table.UpdateEntityAsync(entity, existing.Value!.ETag, TableUpdateMode.Replace, ct);
                    else await _table.AddEntityAsync(entity, ct);
                    return merged;
                }
                catch (RequestFailedException ex) when (ex.Status is 409 or 412)
                {
                    if (attempt < RetryDelaysMs.Length) await Task.Delay(RetryDelaysMs[attempt], ct);
                }
            }
            return null;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            TripCircuit();
            logger.LogWarning(ex, "PoBrawl progress write failed");
            return null;
        }
    }

    private static PoBrawlProgressDto ToDto(TableEntity e)
    {
        var rawFeats = e.GetString("Feats");
        var feats = string.IsNullOrWhiteSpace(rawFeats)
            ? null
            : rawFeats.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return new PoBrawlProgressDto
        {
            Rung = e.GetInt32("Rung") ?? 0,
            BestKoSeconds = e.GetDouble("BestKoSeconds") ?? 0,
            Clears = e.GetInt32("Clears") ?? 0,
            UpdatedAtUnixMs = e.GetInt64("UpdatedAtUnixMs") ?? 0,
            Feats = feats is { Length: > 0 } ? feats : null,
        };
    }

    private static string KeyFor(string userId) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(userId.Trim().ToLowerInvariant())))[..32];

    private async Task EnsureAsync(CancellationToken ct)
    {
        if (Volatile.Read(ref _ensured) == 1) return;
        await _table.CreateIfNotExistsAsync(ct);
        Volatile.Write(ref _ensured, 1);
    }
}

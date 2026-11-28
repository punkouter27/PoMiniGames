using PoMiniGames.Domain.Services;
using Azure;
using Azure.Data.Tables;
using Microsoft.Extensions.Logging;
using PoMiniGames.Domain.Models;
using PoMiniGames.Infrastructure.Storage;

namespace PoMiniGames.Infrastructure.Services;

/// <summary>
/// The pairwise fighter-Elo store shared by PoBrawl's demo board and PoFighter's tournament board: one row per
/// fighter (RowKey = canonical id, partition bounded by the roster), each game on its own table so the
/// two rosters can never share a rating. Not a "best result wins" ratchet: a rating is an accumulator that moves
/// both ways, so every write is a read-modify-write through TableConcurrency applied as an <b>increment</b>
/// (increments commute, so two matches finishing at once compose instead of one clobbering the other).
/// </summary>
public partial class StorageService
{
    /// <summary>All ratings on a board, best first (Elo, then sample size, then id for a stable order).</summary>
    private async Task<List<FighterRating>> ReadFighterRatingsAsync(
        string tableName, string partition, Func<string, string?> liveName)
    {
        if (!IsStorageAvailable())
        {
            return [];
        }

        try
        {
            var ratings = new List<FighterRating>();
            await foreach (var e in Table(tableName).QueryAsync<TableEntity>(
                filter: $"PartitionKey eq '{partition}'", maxPerPage: 1000))
            {
                ratings.Add(FighterRatingFrom(e, liveName));
            }

            return ratings
                .OrderByDescending(r => r.Elo)
                .ThenByDescending(r => r.Matches)
                .ThenBy(r => r.FighterId, StringComparer.Ordinal)
                .ToList();
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return [];
        }
    }

    /// <summary>
    /// Prices and applies one bout to both fighters. Returns false when storage is down or the write failed (the
    /// bout is dropped; a CPU sample is cheap to lose). The two increments run sequentially with a compensating
    /// undo: a rating change is zero-sum (+delta / -delta) and running them together lets one side land while the
    /// other throws, silently draining or inflating the pool. The residual window (first commits, second fails)
    /// has no cross-partition transaction in Table Storage, so it is compensated; if that also fails storage is
    /// marked unavailable.
    /// </summary>
    private async Task<bool> ApplyFighterBoutAsync(
        string tableName, string partition, string winnerId, string loserId, bool isDraw,
        Func<string, string> displayName, string game, string stamp)
    {
        if (!IsStorageAvailable())
        {
            return false;
        }

        var table = Table(tableName);
        try
        {
            var before = await Task.WhenAll(
                ReadFighterEloAsync(table, winnerId, partition),
                ReadFighterEloAsync(table, loserId, partition));
            var delta = PairwiseEloCalculator.Delta(before[0], before[1], isDraw);
            var winResult = isDraw ? MatchResult.Draw : MatchResult.Win;
            var loseResult = isDraw ? MatchResult.Draw : MatchResult.Loss;

            try
            {
                await ApplyFighterDeltaAsync(table, partition, winnerId, delta, winResult, stamp, displayName);
                await ApplyFighterDeltaAsync(table, partition, loserId, -delta, loseResult, stamp, displayName);
            }
            catch
            {
                try
                {
                    await ApplyFighterDeltaAsync(table, partition, winnerId, -delta, winResult, stamp, displayName, undo: true);
                }
                catch (Exception compensationFailure)
                {
                    MarkUnavailable(compensationFailure);
                    _logger.LogError(compensationFailure,
                        "{Game} Elo: failed to compensate a half-applied match for {WinnerId}; the rating pool is off by {Delta}.",
                        game, winnerId, delta);
                    return false;
                }
                throw;
            }

            return true;
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return false;
        }
    }

    /// <summary>Current stored rating for a fighter, or the configured seed when it has never fought.</summary>
    private static async Task<int> ReadFighterEloAsync(TableClient table, string fighterId, string partition)
    {
        try
        {
            var entity = await table.GetEntityAsync<TableEntity>(partition, fighterId);
            return entity.Value.GetInt32("Elo") ?? PairwiseEloCalculator.Seed;
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            return PairwiseEloCalculator.Seed;
        }
    }

    /// <summary>
    /// Adds <paramref name="delta"/> to a fighter's stored rating and bumps its record. The mutation reads the
    /// rating from the entity the concurrency loop just fetched, so a retry after a 412 re-applies the increment
    /// instead of replaying a stale absolute. <paramref name="undo"/> rolls the same match back: the caller passes
    /// the negated delta and the original result, and that counter is decremented, so a compensated match leaves
    /// no trace. The rating can still come back a point short if the roll-back would push under <c>FloorElo</c>.
    /// </summary>
    private static Task ApplyFighterDeltaAsync(
        TableClient table, string partition, string fighterId, int delta, MatchResult result, string stamp,
        Func<string, string> displayName, bool undo = false) =>
        TableConcurrency.UpdateWithRetryAsync<TableEntity>(
            table,
            partitionKey: partition,
            rowKey: fighterId,
            factory: () => new TableEntity(partition, fighterId),
            mutate: e =>
            {
                var current = e.GetInt32("Elo") ?? PairwiseEloCalculator.Seed;
                var step = undo ? -1 : 1;
                e["FighterId"] = fighterId;
                // Resolved server-side every write, so a roster rename lands on the next match.
                e["DisplayName"] = displayName(fighterId);
                e["Elo"] = PairwiseEloCalculator.ApplyDelta(current, delta);
                // Max(0, ...) so a roll-back can never drive a counter negative.
                e["Wins"] = Math.Max(0, (e.GetInt32("Wins") ?? 0) + (result == MatchResult.Win ? step : 0));
                e["Losses"] = Math.Max(0, (e.GetInt32("Losses") ?? 0) + (result == MatchResult.Loss ? step : 0));
                e["Draws"] = Math.Max(0, (e.GetInt32("Draws") ?? 0) + (result == MatchResult.Draw ? step : 0));
                e["LastUpdated"] = stamp;
                return true;
            });

    /// <summary>
    /// <paramref name="liveName"/> returns the roster's current name for a rateable id (null for one the roster has
    /// dropped): it wins over the stored column so a rename shows immediately on read.
    /// </summary>
    private static FighterRating FighterRatingFrom(TableEntity e, Func<string, string?> liveName)
    {
        var id = e.GetString("FighterId") ?? e.RowKey;
        return new FighterRating
        {
            FighterId = id,
            DisplayName = liveName(id) ?? e.GetString("DisplayName") ?? id,
            Elo = e.GetInt32("Elo") ?? PairwiseEloCalculator.Seed,
            Wins = e.GetInt32("Wins") ?? 0,
            Losses = e.GetInt32("Losses") ?? 0,
            Draws = e.GetInt32("Draws") ?? 0,
            LastUpdated = e.GetString("LastUpdated") ?? "",
        };
    }
}

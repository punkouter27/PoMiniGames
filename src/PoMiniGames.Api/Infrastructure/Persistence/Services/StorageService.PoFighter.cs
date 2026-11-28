using PoMiniGames.Domain.Services;
using Azure.Data.Tables;
using Microsoft.Extensions.Logging;
using PoMiniGames.Domain.Models;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Infrastructure.Services;

/// <summary>
/// PoFighter's CPU-vs-CPU tournament fighter Elo (the shared store is in StorageService.FighterElo.cs) plus
/// its per-bout log for the dossier.
/// </summary>
public partial class StorageService
{
    public Task<List<FighterRating>> GetPoFighterRatingsAsync() =>
        ReadFighterRatingsAsync(PoFighterEloTable, PoFighterEloPartition, PoFighterLiveName);

    private static string? PoFighterLiveName(string id) => PoFighterRoster.IsRateable(id) ? PoFighterRoster.DisplayName(id) : null;

    public async Task<(FighterRating Winner, FighterRating Loser)?> RecordPoFighterBoutAsync(
        string winnerFighterId, string loserFighterId, bool isDraw)
    {
        var winnerId = PoFighterRoster.Canonicalize(winnerFighterId)
            ?? throw new ArgumentException($"'{winnerFighterId}' is not a rateable PoFighter fighter.", nameof(winnerFighterId));
        var loserId = PoFighterRoster.Canonicalize(loserFighterId)
            ?? throw new ArgumentException($"'{loserFighterId}' is not a rateable PoFighter fighter.", nameof(loserFighterId));
        if (string.Equals(winnerId, loserId, StringComparison.Ordinal))
        {
            throw new ArgumentException("A fighter cannot fight itself.", nameof(loserFighterId));
        }

        var stamp = DateTime.UtcNow.ToString("o");
        if (!await ApplyFighterBoutAsync(PoFighterEloTable, PoFighterEloPartition, winnerId, loserId, isDraw,
                PoFighterRoster.DisplayName, "PoFighter", stamp))
        {
            return null;
        }

        var table = Table(PoFighterEloTable);
        try
        {
            var rows = await Task.WhenAll(
                table.GetEntityAsync<TableEntity>(PoFighterEloPartition, winnerId),
                table.GetEntityAsync<TableEntity>(PoFighterEloPartition, loserId));
            var after = (FighterRatingFrom(rows[0].Value, PoFighterLiveName), FighterRatingFrom(rows[1].Value, PoFighterLiveName));
            await AppendPoFighterBoutAsync(table, winnerId, loserId, isDraw, after.Item1.Elo, after.Item2.Elo, stamp);
            return after;
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return null;
        }
    }

    // The bout log shares the ratings table on its own partition. RowKey = inverted ticks, so a
    // partition scan returns the newest bout first.
    private const string PoFighterBoutPartition = "pofighterbout";

    /// <summary>
    /// Logs a rated bout for the dossier. The rating is already stored, so a failed log is only
    /// a gap in the history: it is reported and swallowed, never failing the bout.
    /// </summary>
    private async Task AppendPoFighterBoutAsync(
        TableClient table, string winnerId, string loserId, bool isDraw, int winnerElo, int loserElo, string stamp)
    {
        try
        {
            var rowKey = $"{DateTime.MaxValue.Ticks - DateTime.UtcNow.Ticks:D19}-{Guid.NewGuid():N}"[..28];
            await table.AddEntityAsync(new TableEntity(PoFighterBoutPartition, rowKey)
            {
                ["WinnerId"] = winnerId,
                ["LoserId"] = loserId,
                ["IsDraw"] = isDraw,
                ["WinnerElo"] = winnerElo,
                ["LoserElo"] = loserElo,
                ["At"] = stamp,
            });
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "PoFighter: the bout {WinnerId} vs {LoserId} was rated but not logged.", winnerId, loserId);
        }
    }

    public async Task<List<PoFighterBout>> GetPoFighterBoutsAsync(string fighterId, int take)
    {
        var id = PoFighterRoster.Canonicalize(fighterId);
        if (id is null || take <= 0 || !IsStorageAvailable())
        {
            return [];
        }

        try
        {
            var bouts = new List<PoFighterBout>(take);
            var filter = TableClient.CreateQueryFilter(
                $"PartitionKey eq {PoFighterBoutPartition} and (WinnerId eq {id} or LoserId eq {id})");
            await foreach (var e in Table(PoFighterEloTable).QueryAsync<TableEntity>(filter, maxPerPage: Math.Min(take, 100)))
            {
                bouts.Add(new PoFighterBout
                {
                    WinnerId = e.GetString("WinnerId") ?? "",
                    LoserId = e.GetString("LoserId") ?? "",
                    IsDraw = e.GetBoolean("IsDraw") ?? false,
                    WinnerElo = e.GetInt32("WinnerElo") ?? PairwiseEloCalculator.Seed,
                    LoserElo = e.GetInt32("LoserElo") ?? PairwiseEloCalculator.Seed,
                    At = e.GetString("At") ?? "",
                });
                if (bouts.Count >= take)
                {
                    break;
                }
            }

            return bouts;
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return [];
        }
    }
}

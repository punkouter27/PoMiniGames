using System.Text.Json;
using System.Runtime.CompilerServices;
using Azure;
using Azure.Data.Tables;
using Azure.Identity;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using PoMiniGames.Domain.Models;
using PoMiniGames.Domain.Abstractions;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Domain.Services;
using PoMiniGames.Infrastructure.Storage;

namespace PoMiniGames.Infrastructure.Services;

/// <summary>
/// The two PoBrawl boards that sit outside the descriptor pattern: the presidents ladder and
/// the demo-mode fighter Elo.
/// </summary>
/// <remarks>
/// These are deliberately not descriptors —
/// a descriptor expresses a best-result ratchet, and both of these are accumulators that
/// move a stored value in either direction. Both go through TableConcurrency.UpdateWithRetryAsync,
/// and the Elo board applies its change as an <b>increment</b> rather than an absolute computed
/// from the read, because increments commute: two demo matches finishing at once compose
/// instead of one clobbering the other.
/// </remarks>
public partial class StorageService
{
    // ── PoBrawl presidents ladder ─────────────────────────────────────────
    // One row per player identity: RowKey = a hash of the claim id (the raw id kept in UserId
    // for the account export/erase), the moderated display name a plain column. PresidentsBeaten
    // only ever ratchets up, one rung per submission at most, and never faster than a real fight
    // can be won — so the board is the server's own count of wins, not the client's claim.
    // Rows from before that (keyed by the typed name, no UserId) could carry any rung under any
    // name; they are left in the table for the account export/erase but never ranked.

    /// <summary>Clamp for the client's adaptive Elo, which only breaks ladder ties.</summary>
    public const int PoBrawlLadderMinElo = 100;
    public const int PoBrawlLadderMaxElo = 3000;

    public async Task<List<PoBrawlLadderEntry>> GetPoBrawlLadderAsync(int limit = 10)
    {
        if (!IsStorageAvailable())
        {
            return [];
        }

        var entries = new List<PoBrawlLadderEntry>();
        try
        {
            await foreach (var e in Table(PoBrawlLadderTable).QueryAsync<TableEntity>(
                filter: $"PartitionKey eq '{PoBrawlLadderPartition}'",
                maxPerPage: 1000))
            {
                if (string.IsNullOrEmpty(e.GetString("UserId")))
                {
                    continue; // A legacy name-keyed row: unattributable, so unranked.
                }
                entries.Add(LadderEntryFrom(e));
            }

            // Most presidents beaten first; higher Elo breaks ties, then earliest clear.
            return entries
                .OrderByDescending(x => x.PresidentsBeaten)
                .ThenByDescending(x => x.Elo)
                .ThenBy(x => x.Date)
                .Take(limit)
                .ToList();
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return [];
        }
    }

    public async Task<(PoBrawlLadderEntry Entry, PoBrawlLadderVerdict Verdict)> SavePoBrawlLadderAsync(
        string userId, PoBrawlLadderEntry entry, TimeSpan minRungInterval)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        var sanitized = entry with
        {
            PlayerName = SanitizeName(entry.PlayerName),
            // Roster-derived, not a literal: a hardcoded 10 truncated every clear past the
            // tenth rung once the roster grew to 15.
            PresidentsBeaten = Math.Clamp(entry.PresidentsBeaten, 0, PoBrawlRoster.Count),
            // The client's own adaptive rating: only a tiebreaker, but still unbounded input.
            Elo = Math.Clamp(entry.Elo, PoBrawlLadderMinElo, PoBrawlLadderMaxElo),
            Date = DefaultDate(entry.Date),
        };

        if (!IsStorageAvailable())
        {
            return (sanitized, PoBrawlLadderVerdict.Unavailable);
        }

        var rowKey = LadderRowKey(userId);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var stored = sanitized with { PresidentsBeaten = 0 };
        var verdict = PoBrawlLadderVerdict.Held;
        try
        {
            await TableConcurrency.UpdateWithRetryAsync<TableEntity>(
                Table(PoBrawlLadderTable),
                partitionKey: PoBrawlLadderPartition,
                rowKey: rowKey,
                factory: () => new TableEntity(PoBrawlLadderPartition, rowKey),
                mutate: e =>
                {
                    // Re-evaluated on every concurrency retry, against the row as re-read.
                    var best = e.GetInt32("PresidentsBeaten") ?? 0;
                    stored = e.ContainsKey("UserId") ? LadderEntryFrom(e) : stored;

                    // One rung past the stored best at most: a run is won one fight at a time, and
                    // every win posts. A claim further up is credited one rung, not refused, so a
                    // player whose row lags (a dropped post) still climbs on the next win.
                    var target = Math.Min(sanitized.PresidentsBeaten, Math.Min(best + 1, PoBrawlRoster.Count));
                    if (target <= best)
                    {
                        verdict = PoBrawlLadderVerdict.Held; // A worse run never overwrites the best.
                        return false;
                    }

                    // A KO, the result hold and the next fight's splash and countdown all sit between
                    // two real rungs; two climbs closer together than that were not fought.
                    if (e.GetInt64("LastRungAtUnixMs") is { } last && now - last < (long)minRungInterval.TotalMilliseconds)
                    {
                        verdict = PoBrawlLadderVerdict.TooFast;
                        return false;
                    }

                    e["UserId"] = userId;
                    e["PlayerName"] = sanitized.PlayerName;
                    e["PresidentsBeaten"] = target;
                    e["Elo"] = sanitized.Elo;
                    e["Date"] = sanitized.Date;
                    e["LastRungAtUnixMs"] = now;
                    stored = sanitized with { PresidentsBeaten = target };
                    verdict = PoBrawlLadderVerdict.Climbed;
                    return true;
                });
        }
        catch (Exception ex)
        {
            MarkUnavailable(ex);
            return (sanitized, PoBrawlLadderVerdict.Unavailable);
        }
        return (stored, verdict);
    }

    /// <summary>Table-safe, case-insensitive row key for a claim id (ids can carry '/', '#' and the like).</summary>
    private static string LadderRowKey(string userId) =>
        Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(userId.Trim().ToLowerInvariant())))[..32];

    private static PoBrawlLadderEntry LadderEntryFrom(TableEntity e) => new()
    {
        PlayerName = e.GetString("PlayerName") ?? "",
        PresidentsBeaten = e.GetInt32("PresidentsBeaten") ?? 0,
        Elo = e.GetInt32("Elo") ?? 0,
        Date = e.GetString("Date") ?? "",
    };

    // ── PoBrawl demo-mode fighter Elo ─────────────────────────────────────
    // One row per fighter, RowKey = canonical fighter id; the shared pairwise store lives in
    // StorageService.FighterElo.cs.

    private static string? PoBrawlLiveName(string id) => PoBrawlRoster.IsRateable(id) ? PoBrawlRoster.DisplayName(id) : null;

    public async Task<List<FighterRating>> GetPoBrawlFighterRatingsAsync(int limit = 10) =>
        (await ReadFighterRatingsAsync(PoBrawlEloTable, PoBrawlEloPartition, PoBrawlLiveName)).Take(limit).ToList();

    public async Task RecordPoBrawlDemoResultAsync(
        string winnerFighterId, string loserFighterId, bool isDraw)
    {
        var winnerId = PoBrawlRoster.Canonicalize(winnerFighterId)
            ?? throw new ArgumentException($"'{winnerFighterId}' is not a rateable PoBrawl fighter.", nameof(winnerFighterId));
        var loserId = PoBrawlRoster.Canonicalize(loserFighterId)
            ?? throw new ArgumentException($"'{loserFighterId}' is not a rateable PoBrawl fighter.", nameof(loserFighterId));

        if (string.Equals(winnerId, loserId, StringComparison.Ordinal))
        {
            throw new ArgumentException("A fighter cannot fight itself.", nameof(loserFighterId));
        }

        // Storage down or a failed write: the match is dropped. A demo sample is cheap to lose.
        await ApplyFighterBoutAsync(PoBrawlEloTable, PoBrawlEloPartition, winnerId, loserId, isDraw,
            PoBrawlRoster.DisplayName, "PoBrawl", DateTime.UtcNow.ToString("o"));
    }
}

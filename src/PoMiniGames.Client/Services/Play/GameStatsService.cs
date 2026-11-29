#pragma warning disable CA1822 // Preserved as scoped service instance API for injected callers and tests.
using Microsoft.JSInterop;
using PoMiniGames.Client.Models;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;

namespace PoMiniGames.Client.Services.Play;

public class GameStatsService
{
    private static readonly Dictionary<string, PlayerStats> _statsCache = new();
    private const string StorageKeyPrefix = "pominigames:stats:";
    private const string AdaptiveKeyPrefix = "pominigames:adaptive:";
    // Holds the last game page path ("pobrawl/1player"); an older value holding a bare key
    // ("pobrawl") still resolves to that game's first page.
    private const string LastGameKey = "pominigames:last-game";

    public PlayerStats GetStats(string gameKey, string playerName)
    {
        var cacheKey = $"{gameKey}_{playerName}";
        if (_statsCache.TryGetValue(cacheKey, out var cached))
            return cached;

        var storageKey = $"{StorageKeyPrefix}{gameKey}";
        var stored = LocalStorageService.GetItem(storageKey, ApiJsonContext.Default.PlayerStats);
        if (stored != null && stored.PlayerName == playerName)
        {
            _statsCache[cacheKey] = stored;
            return stored;
        }

        var newStats = new PlayerStats
        {
            PlayerId = GetOrCreatePlayerId(),
            PlayerName = playerName
        };
        _statsCache[cacheKey] = newStats;
        return newStats;
    }

    public DifficultyStats GetDifficultyBucket(PlayerStats stats, Difficulty difficulty)
    {
        return difficulty switch
        {
            Difficulty.Easy => stats.Easy,
            Difficulty.Medium => stats.Medium,
            Difficulty.Hard => stats.Hard,
            _ => stats.Medium
        };
    }

    public async Task<PlayerStats> RecordResult(string gameKey, string playerName, Difficulty difficulty, GameResult result)
    {
        var stats = GetStats(gameKey, playerName);
        var bucket = GetDifficultyBucket(stats, difficulty);

        switch (result)
        {
            case GameResult.Win:
                bucket.Wins++;
                bucket.WinStreak++;
                break;
            case GameResult.Loss:
                bucket.Losses++;
                bucket.WinStreak = 0;
                break;
            case GameResult.Draw:
                bucket.Draws++;
                bucket.WinStreak = 0;
                break;
        }

        bucket.EloRating = ComputeEloRating(bucket, difficulty);
        await SaveStats(gameKey, stats);
        ResultRecorded?.Invoke(gameKey);
        return stats;
    }

    /// <summary>
    /// Raised after any game's W/L/D result is written locally, by either rating path.
    /// Every result reaches one of the two, whether it came through GameResultService or a
    /// page that records on its own, so this is the one place "a result was recorded" is
    /// observable (achievements listen here).
    /// </summary>
    public event Action<string>? ResultRecorded;

    public async Task SaveStats(string gameKey, PlayerStats stats)
    {
        var cacheKey = $"{gameKey}_{stats.PlayerName}";
        _statsCache[cacheKey] = stats;
        var storageKey = $"{StorageKeyPrefix}{gameKey}";
        LocalStorageService.SetItem(storageKey, stats, ApiJsonContext.Default.PlayerStats);
    }

    // ── Adaptive single-rating ELO (e.g. Connect Five 1-player) ──────────────
    // A single skill rating per game. The CPU is matched to the player's current
    // ELO, so each game is a ~50/50 challenge that ramps up as the player wins.
    private const int AdaptiveK = 32;

    public AdaptiveRating GetAdaptiveRating(string gameKey, string playerName)
    {
        // Per-player slot: changing initials on the same browser must never wipe
        // another player's accumulated rating.
        var stored = LocalStorageService.GetItem(
            $"{AdaptiveKeyPrefix}{gameKey}_{playerName}", ApiJsonContext.Default.AdaptiveRating);
        if (stored != null && stored.PlayerName == playerName)
            return stored;

        // Legacy single-slot fallback (pre per-player keys). Adopt it when it
        // belongs to this player; the next recorded result re-saves it under the
        // per-player key above.
        var legacy = LocalStorageService.GetItem(
            $"{AdaptiveKeyPrefix}{gameKey}", ApiJsonContext.Default.AdaptiveRating);
        if (legacy != null && legacy.PlayerName == playerName)
            return legacy;

        return new AdaptiveRating
        {
            PlayerName = playerName,
            Elo = AdaptiveRating.StartingElo,
            Peak = AdaptiveRating.StartingElo
        };
    }

    /// <summary>
    /// Apply one game's result to the adaptive rating using the standard ELO
    /// formula against <paramref name="cpuElo"/> (the rating of the CPU that was
    /// actually played this game), then persist. When the CPU was matched to the
    /// player's rating this yields ±<see cref="AdaptiveK"/>/2 per win/loss.
    /// </summary>
    public AdaptiveRating RecordAdaptiveResult(string gameKey, string playerName, int cpuElo, GameResult result)
    {
        var rating = GetAdaptiveRating(gameKey, playerName);

        var expected = 1.0 / (1.0 + Math.Pow(10, (cpuElo - rating.Elo) / 400.0));
        var score = result switch
        {
            GameResult.Win => 1.0,
            GameResult.Draw => 0.5,
            _ => 0.0
        };
        var newElo = (int)Math.Round(rating.Elo + AdaptiveK * (score - expected));
        rating.Elo = Math.Clamp(newElo, 100, 3000);
        rating.Peak = Math.Max(rating.Peak, rating.Elo);

        switch (result)
        {
            case GameResult.Win: rating.Wins++; rating.WinStreak++; break;
            case GameResult.Loss: rating.Losses++; rating.WinStreak = 0; break;
            case GameResult.Draw: rating.Draws++; rating.WinStreak = 0; break;
        }

        LocalStorageService.SetItem(
            $"{AdaptiveKeyPrefix}{gameKey}_{playerName}", rating, ApiJsonContext.Default.AdaptiveRating);
        ResultRecorded?.Invoke(gameKey);
        return rating;
    }

    // ── Play counts (games with no win condition) ────────────────────────────
    // Games with no outcome and no score (the simulations) carry neither a W/L record nor a leaderboard entry. A session count is
    // the only honest thing the profile can report for them — inventing a score
    // would be a new feature, not stats coverage.
    private const string PlayCountKeyPrefix = "pominigames:plays:";

    /// <remarks>
    /// Keyed by the stable player id, NOT the display name. The name is mutable and
    /// resolves late: it starts empty, is filled by an async localStorage read, and can be
    /// changed from the hub at any time. Keying on it meant a session recorded before the
    /// read finished was filed under a name the profile never reads back — the count
    /// silently showed zero.
    ///
    /// The id is created synchronously on first use and never changes, so it also
    /// removes the ordering hazard entirely: callers need not await anything.
    ///
    /// Trade-off: two identities used in the same browser share one counter. For a
    /// "times played" tally that is the better failure mode than losing the count on
    /// every change of initials.
    /// </remarks>
    private string PlayCountKey(string gameKey) =>
        $"{PlayCountKeyPrefix}{gameKey}_{GetOrCreatePlayerId()}";

    public int GetPlayCount(string gameKey)
    {
        var raw = LocalStorageService.GetItem<string>(PlayCountKey(gameKey));
        return int.TryParse(raw, out var n) && n > 0 ? n : 0;
    }

    /// <summary>
    /// Counts one *session* of a game, not one round — the profile tile reads "N sessions",
    /// so this runs once per game page visit (GameShell does it for every game; see
    /// <see cref="PlayKeyForPath"/>).
    /// </summary>
    public int RecordPlay(string gameKey)
    {
        var next = GetPlayCount(gameKey) + 1;
        LocalStorageService.SetItem(PlayCountKey(gameKey), next.ToString(System.Globalization.CultureInfo.InvariantCulture));
        return next;
    }

    /// <summary>
    /// The catalogue game a page address belongs to ("pomule/1player?kiosk=2" →
    /// "pomule"), or null for an address that is not a game. Matched on the first path
    /// segment of each game's mode URLs, so it needs no list of its own — Fun Quiz lives at
    /// /funquiz but keeps its stats under "pofunquiz", and that is the key this returns.
    /// </summary>
    public static string? PlayKeyForPath(string relativePath)
    {
        static string FirstSegment(string path) =>
            path.TrimStart('/').Split('?', '#')[0].Split('/')[0];

        var segment = FirstSegment(relativePath);
        if (segment.Length == 0) return null;
        return GameCatalog.All
            .FirstOrDefault(g => g.Modes.Any(m => string.Equals(FirstSegment(m.Url), segment, StringComparison.OrdinalIgnoreCase)))
            ?.Key.Value;
    }

    /// <summary>
    /// Remember the game page just opened (path and mode, e.g. "pobrawl/1player"), for the home
    /// page's Continue link. GameShell calls it for every game, so no page has to. A demo is
    /// watched, not played, so it is not remembered.
    /// </summary>
    public static void NoteLastPlayed(string relativePath)
    {
        var path = relativePath.Split('?', '#')[0].Trim('/');
        if (path.Split('/') is [_, "demo", ..]) return;
        LocalStorageService.SetItem(LastGameKey, path);
    }

    /// <summary>
    /// The last game page opened, resolved against the catalogue; null when there is none or the
    /// stored page is not a game any more (an old key, a removed game).
    /// </summary>
    public static LastPlayed? GetLastPlayed()
    {
        var path = LocalStorageService.GetItem<string>(LastGameKey);
        if (string.IsNullOrEmpty(path) || PlayKeyForPath(path) is not { } key) return null;
        var game = GameCatalog.All.FirstOrDefault(g => g.Key.Value == key);
        return game is null ? null : new LastPlayed(game.Title, game.Icon, "/" + path);
    }

    public sealed record LastPlayed(string Title, string Icon, string Url);

    private int ComputeEloRating(DifficultyStats ds, Difficulty difficulty)
    {
        var aiElo = difficulty switch
        {
            Difficulty.Easy => 800,
            Difficulty.Medium => 1200,
            Difficulty.Hard => 1600,
            _ => 1200
        };

        if (ds.TotalGames == 0) return 1000;

        var K = 32;
        var expected = 1.0 / (1.0 + Math.Pow(10, (aiElo - 1000) / 400.0));
        var elo = 1000
            + ds.Wins * K * (1.0 - expected)
            + ds.Draws * K * (0.5 - expected)
            + ds.Losses * K * (0.0 - expected);

        return Math.Max(0, (int)Math.Round(elo));
    }

    private string GetOrCreatePlayerId()
    {
        const string StorageKey = "pominigames:player-id";
        var playerId = LocalStorageService.GetItem<string>(StorageKey);
        if (string.IsNullOrEmpty(playerId))
        {
            playerId = $"po_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}_{Guid.NewGuid().ToString("N")[..7]}";
            LocalStorageService.SetItem(StorageKey, playerId);
        }
        return playerId;
    }
}

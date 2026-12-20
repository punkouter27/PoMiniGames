using PoMiniGames.Domain.Abstractions;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Features.Integrity;
using PoMiniGames.Features.MatchHistory;
using PoMiniGames.Features.Shared;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.PoBrawl.Online;

/// <summary>
/// Idempotent server-side recorder for finished PoBrawl 1v1 matches. Called automatically by
/// <see cref="PoBrawlMatchPump"/> when a fight finishes (so ratings survive even if both tabs close
/// before posting) and reused by <c>POST /api/pobrawl/matches</c> as a retry fallback.
/// </summary>
public sealed class PoBrawlOnlineResultRecorder
{
    private readonly IStorageService _storage;
    private readonly ScoreIntegrityGuard _integrity;
    private readonly MatchHistoryRepository _matchHistory;
    private readonly ILogger<PoBrawlOnlineResultRecorder> _log;

    public PoBrawlOnlineResultRecorder(
        IStorageService storage,
        ScoreIntegrityGuard integrity,
        MatchHistoryRepository matchHistory,
        ILogger<PoBrawlOnlineResultRecorder> log)
    {
        _storage = storage;
        _integrity = integrity;
        _matchHistory = matchHistory;
        _log = log;
    }

    public async Task<bool> RecordCornerAsync(
        PoBrawlMatchService match,
        string userId,
        string? displayName,
        bool isGuest,
        CancellationToken ct)
    {
        var truth = match.BuildResultForPrincipal(userId);
        if (truth is null || truth.Abandoned) return true;

        var localLost = truth.Outcome == PoBrawlOutcome.Loss;
        var isDraw = truth.Outcome == PoBrawlOutcome.Draw;
        var winnerPid = localLost ? truth.OpponentId : userId;
        var loserPid = localLost ? userId : truth.OpponentId;
        if (string.Equals(PrincipalIds.Sanitize(winnerPid), PrincipalIds.Sanitize(loserPid), StringComparison.Ordinal))
        {
            return false;
        }

        var ownName = BoardName(displayName, isGuest);
        var opponentName = BoardName(truth.OpponentDisplayName, isGuest: false);

        await _matchHistory.RecordAsync(new MatchRecordRequest(
            Owner: ownName,
            Game: GameKey.PoBrawl.Value,
            Mode: "multiplayer",
            OpponentName: opponentName,
            OpponentType: "player",
            Outcome: truth.Outcome.ToString().ToLowerInvariant(),
            OwnerType: isGuest ? "guest" : "player",
            MatchId: match.MatchId), ct);

        switch (await _matchHistory.TryClaimEloIncrementAsync(match.MatchId, ct))
        {
            case EloClaim.AlreadyClaimed:
                return true;
            case EloClaim.Unavailable:
                return false;
        }

        var written = await _storage.RecordPoBrawlOnlineMatchAsync(
            winnerPrincipalId: PrincipalIds.Sanitize(winnerPid),
            loserPrincipalId: PrincipalIds.Sanitize(loserPid),
            winnerDisplayName: localLost ? opponentName : ownName,
            loserDisplayName: localLost ? ownName : opponentName,
            isDraw: isDraw);
        if (!written)
        {
            await _matchHistory.ReleaseEloIncrementAsync(match.MatchId, ct);
            _log.LogWarning("PoBrawl online Elo for {MatchId} did not land; claim released for a retry.", match.MatchId);
            return false;
        }
        return true;
    }

    public async Task RecordFinishedMatchAsync(PoBrawlMatchService match, CancellationToken ct)
    {
        if (match.FinishedAtUtc is null || match.IsAbandoned) return;
        foreach (var corner in match.Roster)
        {
            try
            {
                await RecordCornerAsync(match, corner.PrincipalId, corner.DisplayName, corner.IsGuest, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _log.LogWarning(ex, "PoBrawl server-side result record failed for match {MatchId} player {Principal}",
                    match.MatchId, corner.PrincipalId);
            }
        }
    }

    public string BoardName(string? name, bool isGuest)
    {
        var resolved = _integrity.ResolveDisplayName(name, isGuest ? "Guest" : "Player").Trim();
        return resolved.Length > 24 ? resolved[..24].TrimEnd() : resolved;
    }
}

using Microsoft.AspNetCore.Mvc;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Features.Identity;
using PoMiniGames.Features.Shared;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.PoBrawl.Online;

/// <summary>
/// Result ingest for live PoBrawl 1v1. The match service hands each client its
/// own <see cref="PoBrawlMatchResult"/> when the fight ends; this endpoint is
/// what the client POSTs that result to.
/// </summary>
/// <remarks>
/// <para>
/// <b>Everything the result depends on is server-derived.</b> The request body
/// is only consulted for the match id; outcome, opponent and duration come from the still-held
/// <see cref="PoBrawlMatchService"/> via <see cref="PoBrawlMatchService.BuildResultForPrincipal"/>.
/// Pricing Elo off the client's own claim of who won would let a hand-crafted POST
/// mint arbitrary rating swings for, or against, any principal.
/// </para>
/// <para>
/// <b>Both corners POST the same match, so the Elo increment is claimed once per MATCH</b>
/// (<see cref="MatchHistoryRepository.TryClaimEloIncrementAsync"/>) — not per owner. The
/// history dedup is per-owner and invisible to callers, so before this claim existed each
/// fight's zero-sum rating pair-write ran twice: once per corner that reported it.
/// </para>
/// </remarks>
public static class PoBrawlOnlineMatchEndpoints
{
    public static IEndpointRouteBuilder MapPoBrawlOnlineMatchEndpoints(this IEndpointRouteBuilder app)
    {
        // POST — record a finished 1v1 match and increment both players' Elo. Answers 204 once
        // the swing is applied (or was already); 503 + Retry-After when the rating write did not
        // land, so the client posts again. The ratings surface on the Online MMR board.
        app.MapPost("/pobrawl/matches",
            async (
                [FromBody] PoBrawlMatchResultDto dto,
                HttpContext http,
                PoBrawlOnlineResultRecorder recorder,
                PoBrawlMatchRegistry registry,
                ILoggerFactory loggerFactory,
                CancellationToken ct) =>
            {
                if (string.IsNullOrWhiteSpace(dto.MatchId))
                {
                    return Results.ValidationProblem(
                        new Dictionary<string, string[]> { [nameof(dto.MatchId)] = ["MatchId is required."] });
                }

                var (userId, displayName, isGuest, _) = RequestIdentity.Resolve(http.User);
                if (string.IsNullOrWhiteSpace(userId))
                {
                    return Results.Problem(
                        title: "Player id required",
                        detail: "Live 1v1 matches need a player id so Elo can be attributed.",
                        statusCode: StatusCodes.Status401Unauthorized);
                }

                var match = registry.FindByMatchId(dto.MatchId);
                if (match is null)
                {
                    return Results.Problem(
                        title: "Match not held",
                        detail: "No finished fight with that id is still held. Results must be reported before the fight is swept.",
                        statusCode: StatusCodes.Status404NotFound);
                }
                if (match.FinishedAtUtc is null)
                {
                    return Results.Problem(
                        title: "Match not finished",
                        detail: "That fight is still running — results arrive when the bell rings.",
                        statusCode: StatusCodes.Status409Conflict);
                }
                var truth = match.BuildResultForPrincipal(userId);
                if (truth is null)
                {
                    return Results.Problem(
                        title: "Not a corner of this fight",
                        detail: "Only the two players in the match may report its result.",
                        statusCode: StatusCodes.Status403Forbidden);
                }

                var log = loggerFactory.CreateLogger("PoBrawlOnlineMatches");
                log.LogInformation(
                    "PoBrawl online match POST user={UserId} matchId={MatchId} outcome={Outcome} duration={Duration}s forfeit={Forfeit} abandoned={Abandoned}",
                    userId, dto.MatchId, truth.Outcome, truth.DurationSeconds, truth.Forfeit, truth.Abandoned);

                if (truth.Abandoned) return Results.NoContent();

                var localLost = truth.Outcome == PoBrawlOutcome.Loss;
                var winnerPid = localLost ? truth.OpponentId : userId;
                var loserPid = localLost ? userId : truth.OpponentId;
                if (string.Equals(PrincipalIds.Sanitize(winnerPid), PrincipalIds.Sanitize(loserPid), StringComparison.Ordinal))
                {
                    return ApiValidation.BadRequestProblem("opponent_is_self", "Players cannot report a match against themselves.");
                }

                var ok = await recorder.RecordCornerAsync(match, userId, displayName, isGuest, ct);
                return ok ? Results.NoContent() : RetryLater(http);
            })
            .RequireRateLimiting("highscores");

        return app;
    }

    private static IResult RetryLater(HttpContext http)
    {
        http.Response.Headers.RetryAfter = "5";
        return Results.Problem(
            title: "Rating not recorded",
            detail: "The rating store is unavailable right now; post the same result again shortly.",
            statusCode: StatusCodes.Status503ServiceUnavailable);
    }
}

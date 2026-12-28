using PoMiniGames.Domain.Abstractions;
using PoMiniGames.Domain.Models;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Features.Integrity;
using PoMiniGames.Features.Shared;

namespace PoMiniGames.Features.PoZombie;

/// <summary>
/// PoZombie survival high-score endpoints. One ratcheted row per player; identity is
/// always stamped server-side from the request identity. Demo runs are never submitted.
/// </summary>
internal static class PoZombieEndpoints
{
    public static IEndpointRouteBuilder MapPoZombieScoreEndpoints(this IEndpointRouteBuilder app)
    {
        var scores = app.MapGroup("/pozombie/highscores").WithTags("HighScores");

        scores.MapGet("", async (IStorageService storage, int count = 10, bool weekly = false) =>
            {
                count = Math.Clamp(count, 1, 100);
                var rows = await storage.GetPoZombieHighScoresAsync(count, weekly);
                return Results.Ok(rows);
            })
            .WithName("GetPoZombieHighScores")
            .Produces<IEnumerable<PoZombieHighScore>>(StatusCodes.Status200OK)
            .RequireRateLimiting("leaderboard-read");

        scores.MapPost("", async (PoZombieRunRequest request, HttpContext http,
                IStorageService storage, ScoreIntegrityGuard integrity, ILoggerFactory loggerFactory) =>
            {
                var log = loggerFactory.CreateLogger("PoMiniGames.Features.PoZombie");
                var errors = PoZombieScore.Validate(
                    request.Score, request.Wave, request.Kills, request.Headshots, request.SurvivalSeconds);
                if (errors.Count > 0) return Results.ValidationProblem(errors);

                var admission = ScoreEndpointHelpers.Admit(http, integrity, GameKey.PoZombie, request.Score);
                if (admission.Problem is { } problem)
                {
                    PoZombieLog.ScoreRejected(log, request.Score, admission.FailureCode!);
                    return problem;
                }

                var (identity, name) = (admission.Identity, admission.Name);
                var saved = await storage.SavePoZombieHighScoreAsync(new PoZombieHighScore
                {
                    PlayerName = name,
                    UserId = identity.UserId,
                    IsGuest = identity.IsGuest,
                    Score = request.Score,
                    Wave = request.Wave,
                    Kills = request.Kills,
                    Headshots = request.Headshots,
                    SurvivalSeconds = request.SurvivalSeconds,
                    AchievedAtUtc = DateTimeOffset.UtcNow,
                });

                PoZombieLog.ScoreSaved(log, identity.UserId, identity.IsGuest, request.Score, request.Wave);
                return Results.Created("/api/pozombie/highscores", saved);
            })
            .WithName("SavePoZombieHighScore")
            .Produces<PoZombieHighScore>(StatusCodes.Status201Created)
            .ProducesValidationProblem()
            .RequireRateLimiting("highscores");

        return app;
    }
}

public sealed record PoZombieRunRequest(int Score, int Wave, int Kills, int Headshots, double SurvivalSeconds);

internal static partial class PoZombieLog
{
    [LoggerMessage(Level = LogLevel.Information,
        Message = "PoZombie run saved user={UserId} guest={IsGuest} score={Score} wave={Wave}")]
    public static partial void ScoreSaved(ILogger logger, string userId, bool isGuest, int score, int wave);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "PoZombie run rejected: score={Score} ({Reason})")]
    public static partial void ScoreRejected(ILogger logger, int score, string reason);
}

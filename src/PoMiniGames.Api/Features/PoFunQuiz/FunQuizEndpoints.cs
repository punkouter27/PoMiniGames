using Microsoft.AspNetCore.Mvc;
using PoMiniGames.Domain.Services;
using PoMiniGames.Features.Identity;
using PoMiniGames.Features.PoFunQuiz.Storage;
using PoMiniGames.Features.Shared;

namespace PoMiniGames.Features.PoFunQuiz;

/// <summary>
/// Minimal-API endpoints for PoFunQuiz: the leaderboard submit / fetch. The game itself is
/// online-only and runs on the SignalR hub (<see cref="FunQuizHub"/>), which deals the questions
/// server-side. (A public GET /api/funquiz/quiz/questions handed out the bank with its answers
/// and had no caller; removed 2026-11-29.)
/// </summary>
public static class FunQuizEndpoints
{
    public static IEndpointRouteBuilder MapFunQuizEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/funquiz").WithTags("PoFunQuiz");

        // ── Leaderboard ────────────────────────────────────────────────────────

        group.MapGet("/leaderboard", async (
            [FromQuery] string? category,
            [FromQuery] int? top,
            LeaderboardRepository repo,
            CancellationToken cancellationToken) =>
        {
            var cat = Enum.TryParse<QuestionCategory>(category, ignoreCase: true, out var c) ? c : QuestionCategory.General;
            var entries = await repo.GetTopAsync(cat, top ?? 10, cancellationToken);
            return Results.Ok(entries);
        })
        .WithName("FunQuiz_GetLeaderboard")
        .WithSummary("Top PoFunQuiz players for a category");

        group.MapPost("/leaderboard", async (
            [FromBody] LeaderboardEntry body,
            HttpContext ctx,
            LeaderboardRepository repo,
            CancellationToken cancellationToken) =>
        {
            // Anti-spoof: the stored name comes from the caller's claims, never the body.
            // The board is readable by anyone, so it must be a display name and
            // never an email: an address-shaped claim keeps only the part before the '@'.
            var claimed = RequestIdentity.Resolve(ctx.User).DisplayName;
            var at = claimed.IndexOf('@');
            body.PlayerName = DisplayNameSanitizer.Sanitize(at > 0 ? claimed[..at] : claimed, fallback: "Player").Value;
            body.Score = Math.Clamp(body.Score, 0, 10_000);
            // The row key is derived from the date, so a client-chosen one mints unlimited rows.
            body.DatePlayed = DateTime.UtcNow;
            await repo.SubmitAsync(body, cancellationToken);
            return Results.Created("/api/funquiz/leaderboard", body);
        })
        .RequireRateLimiting("highscores")
        .WithName("FunQuiz_SubmitLeaderboard");

        return app;
    }
}

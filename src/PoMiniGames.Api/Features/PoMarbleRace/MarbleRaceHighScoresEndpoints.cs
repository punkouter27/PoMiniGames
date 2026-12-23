using System.Diagnostics.Metrics;
using System.Text.Json;
using Azure.Storage.Blobs;
using PoMiniGames.Domain.Abstractions;
using PoMiniGames.Domain.Models;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Features.Identity;
using PoMiniGames.Features.Integrity;
using PoMiniGames.Features.Shared;
using PoMiniGames.Shared.Games;

// Namespace follows the folder (Features/PoMarbleRace). It previously said
// Features.HighScores, which is a different slice that already exists — so this
// file sat in one vertical slice while claiming membership of another.
namespace PoMiniGames.Features.PoMarbleRace;

/// <summary>Minimal API endpoints for PoMarbleRace high scores (higher score is better).</summary>
public static class MarbleRaceHighScoresEndpoints
{
    public const string GhostContainerName = "pomarblerace-ghosts";
    public const int MaxGhostPayloadLength = 24_000;

    private static readonly Meter TelemetryMeter = new("PoMiniGames.PoMarbleRace");
    private static readonly Counter<long> RacesCompleted = TelemetryMeter.CreateCounter<long>("pomarblerace.races.completed");
    private static readonly Counter<long> SetpieceEliminations = TelemetryMeter.CreateCounter<long>("pomarblerace.setpiece.eliminations");
    private static readonly Histogram<double> PhysicsStepMs = TelemetryMeter.CreateHistogram<double>("pomarblerace.physics.step_ms", "ms");

    public static IEndpointRouteBuilder MapMarbleRaceHighScoresEndpoints(this IEndpointRouteBuilder app)
    {
        // PoMarbleRace high scores share /api/marblerace/highscores.
        var marble = app.MapGroup("/marblerace/highscores").WithTags("HighScores");

        marble.MapGet("",
            async (IStorageService storage, int count = 10) =>
            {
                count = Math.Clamp(count, 1, 50);
                var scores = await storage.GetMarbleRaceHighScoresAsync(count);
                return Results.Ok(scores);
            })
            .WithName("GetMarbleRaceHighScores")
            .WithSummary("Top PoMarbleRace high scores")
            .Produces<IEnumerable<MarbleRaceHighScore>>(StatusCodes.Status200OK);

        marble.MapPost("",
            async (MarbleRaceHighScoreRequest request,
                   HttpContext http,
                   IStorageService storage,
                   ScoreIntegrityGuard integrity,
                   ILoggerFactory loggerFactory) =>
            {
                var log = loggerFactory.CreateLogger("MarbleRaceHighScores");

                // Allow-list the one client-supplied value we accept: a score inside the legal
                // range. MarbleRaceScore is the only way to hold one, so nothing downstream has
                // to re-check it.
                if (!MarbleRaceScore.TryCreate(request.BestScore, out var score))
                {
                    MarbleRaceLog.ScoreRejected(log, request.BestScore, MarbleRaceScore.Min, MarbleRaceScore.Max);
                    return Results.ValidationProblem(new Dictionary<string, string[]>
                    {
                        [nameof(request.BestScore)] =
                            [$"Score must be between {MarbleRaceScore.Min:N0} and {MarbleRaceScore.Max:N0}."],
                    });
                }

                // The stored total is the server's own sum over the run's races, never the
                // claimed one — see MarbleRaceRunVerifier. A run it cannot recompute is refused
                // with 422, which the client treats as final rather than parking it for retry.
                var verified = MarbleRaceRunVerifier.Score(request.MapId, request.Races);
                if (verified is not { } recomputed)
                {
                    MarbleRaceLog.RunUnverifiable(log, request.MapId, request.Races?.Length ?? 0);
                    return Results.Problem("This run could not be verified.", statusCode: StatusCodes.Status422UnprocessableEntity);
                }
                if (recomputed != score.Value) MarbleRaceLog.ClaimMismatch(log, score.Value, recomputed);
                score = MarbleRaceScore.Clamp(recomputed);

                // Plausibility, on top of the checks above: the guard measures how long this
                // player's session has actually been open and rejects a point total that no run of
                // that length could have produced. See ScoreIntegrityGuard.
                // Server-authoritative identity: the body carries no name, so a caller cannot post
                // under someone else's. Even a claim-derived name is player-chosen — a player's
                // initials are whatever the account holder typed — so it goes through moderation.
                var admission = ScoreEndpointHelpers.Admit(http, integrity, GameKey.PoMarbleRace, score.Value);
                if (admission.Problem is { } problem)
                {
                    return problem;
                }

                var (identity, name) = (admission.Identity, admission.Name);

                var saved = await storage.SaveMarbleRaceHighScoreAsync(new MarbleRaceHighScore
                {
                    PlayerInitials = name,
                    UserId = identity.UserId,
                    IsGuest = identity.IsGuest,
                    BestScore = score,
                    AchievedAtUtc = DateTimeOffset.UtcNow,
                });

                MarbleRaceLog.ScoreSaved(log, identity.UserId, identity.IsGuest, saved.BestScore);
                return Results.Created("/api/marblerace/highscores", saved);
            })
            .WithName("SaveMarbleRaceHighScore")
            .WithSummary("Submit a new PoMarbleRace high score")
            .Produces<MarbleRaceHighScore>(StatusCodes.Status201Created)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .RequireRateLimiting("highscores");

        // ── world records: fastest finish per map (track picker) ──
        var records = app.MapGroup("/marblerace/records").WithTags("HighScores");

        records.MapGet("",
            async (IStorageService storage) => Results.Ok(await storage.GetMarbleRaceMapRecordsAsync()))
            .WithName("GetMarbleRaceMapRecords")
            .WithSummary("Fastest finish on each PoMarbleRace map")
            .Produces<IEnumerable<MarbleRaceMapRecord>>(StatusCodes.Status200OK);

        records.MapPost("",
            async (MarbleRaceRecordRequest request, HttpContext http, IStorageService storage, ScoreIntegrityGuard integrity) =>
            {
                // Same physical bound the run check uses: no finish faster than the course allows.
                if (!MarbleRaceRunVerifier.IsPlausibleFinish(request.MapId, request.FinishSeconds))
                {
                    return Results.ValidationProblem(new Dictionary<string, string[]>
                    {
                        [nameof(request.FinishSeconds)] = ["Not a possible finish time for this map."],
                    });
                }
                var identity = RequestIdentity.Resolve(http.User);
                var name = integrity.ResolveDisplayName(identity.DisplayName, identity.IsAuthenticated ? "Player" : "Guest");
                var entry = new MarbleRaceMapRecord
                {
                    MapId = request.MapId,
                    Seconds = Math.Round(request.FinishSeconds, 2),
                    PlayerName = name,
                    UserId = identity.UserId,
                    IsGuest = identity.IsGuest,
                    AchievedAtUtc = DateTimeOffset.UtcNow,
                };

                // The Daily Canyon has no all-time record (tomorrow's is a different course): the
                // finish goes on the board of the day it was raced, one ratcheted row per player.
                // That the run used that day's seed is the client's word; nothing here can check it.
                if (request.MapId == MarbleRaceDaily.MapId)
                {
                    if (!MarbleRaceDaily.TryDayKey(request.Day, DateTime.UtcNow, out var day))
                    {
                        return Results.ValidationProblem(new Dictionary<string, string[]>
                        {
                            [nameof(request.Day)] = ["Day must be today's date (UTC) in yyyy-MM-dd form."],
                        });
                    }
                    return Results.Ok(await storage.SaveMarbleRaceDailyTimeAsync(entry, day));
                }

                // The board keeps the faster of this and the standing record (ShouldOverwrite).
                var saved = await storage.SaveMarbleRaceMapRecordAsync(entry);
                return Results.Ok(saved);
            })
            .WithName("SubmitMarbleRaceMapRecord")
            .WithSummary("Offer a finish time as a PoMarbleRace map record")
            .Produces<MarbleRaceMapRecord>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .RequireRateLimiting("highscores");

        // ── Daily Canyon: today's board (each player's fastest finish on today's course) ──
        app.MapGet("/marblerace/daily",
            async (IStorageService storage, int count = 10) =>
                Results.Ok(await storage.GetMarbleRaceDailyTimesAsync(
                    MarbleRaceDaily.TodayKey(DateTime.UtcNow), Math.Clamp(count, 1, 50))))
            .WithTags("HighScores")
            .WithName("GetMarbleRaceDailyTimes")
            .WithSummary("Today's PoMarbleRace Daily Canyon board, fastest first")
            .Produces<IEnumerable<MarbleRaceMapRecord>>(StatusCodes.Status200OK);

        // ── World-Record Ghost Replays (Azure Blob Storage, #20) ──
        app.MapGet("/marblerace/ghosts/{mapId:int}",
            async (int mapId, BlobServiceClient? blobs, CancellationToken ct) =>
            {
                if (blobs is null || mapId < 1 || mapId > 16) return Results.NoContent();
                try
                {
                    var blob = blobs.GetBlobContainerClient(GhostContainerName).GetBlobClient($"map-{mapId}.json");
                    if (!await blob.ExistsAsync(ct)) return Results.NoContent();
                    var dl = await blob.DownloadContentAsync(ct);
                    var dto = dl.Value.Content.ToObjectFromJson<MarbleRaceGhostDto>(new JsonSerializerOptions(JsonSerializerDefaults.Web));
                    return dto is null ? Results.NoContent() : Results.Ok(dto);
                }
                catch
                {
                    return Results.NoContent();
                }
            })
            .WithTags("HighScores")
            .WithName("GetMarbleRaceGhost")
            .WithSummary("Fastest recorded ghost replay for a PoMarbleRace map")
            .Produces<MarbleRaceGhostDto>(StatusCodes.Status200OK)
            .Produces(StatusCodes.Status204NoContent);

        app.MapPost("/marblerace/ghosts/{mapId:int}",
            async (int mapId, MarbleRaceGhostUploadRequest request, HttpContext http, BlobServiceClient? blobs, ScoreIntegrityGuard integrity, CancellationToken ct) =>
            {
                if (string.IsNullOrWhiteSpace(request.Payload) || request.Payload.Length > MaxGhostPayloadLength)
                {
                    return Results.ValidationProblem(new Dictionary<string, string[]>
                    {
                        [nameof(request.Payload)] = [$"Ghost payload must be between 1 and {MaxGhostPayloadLength} characters."],
                    });
                }
                if (!MarbleRaceRunVerifier.IsPlausibleFinish(mapId, request.FinishSeconds))
                {
                    return Results.ValidationProblem(new Dictionary<string, string[]>
                    {
                        [nameof(request.FinishSeconds)] = ["Not a possible finish time for this map."],
                    });
                }
                if (blobs is null) return Results.NoContent();

                var identity = RequestIdentity.Resolve(http.User);
                var name = integrity.ResolveDisplayName(identity.DisplayName, identity.IsAuthenticated ? "Player" : "Guest");
                var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web);
                try
                {
                    var container = blobs.GetBlobContainerClient(GhostContainerName);
                    await container.CreateIfNotExistsAsync(cancellationToken: ct);
                    var blob = container.GetBlobClient($"map-{mapId}.json");
                    if (await blob.ExistsAsync(ct))
                    {
                        var existing = (await blob.DownloadContentAsync(ct)).Value.Content.ToObjectFromJson<MarbleRaceGhostDto>(jsonOpts);
                        if (existing is not null && existing.FinishSeconds > 0 && request.FinishSeconds >= existing.FinishSeconds)
                        {
                            return Results.Ok(existing);
                        }
                    }
                    var dto = new MarbleRaceGhostDto(mapId, Math.Round(request.FinishSeconds, 2), name, request.Payload, DateTimeOffset.UtcNow);
                    await blob.UploadAsync(BinaryData.FromObjectAsJson(dto, jsonOpts), overwrite: true, cancellationToken: ct);
                    return Results.Ok(dto);
                }
                catch
                {
                    return Results.NoContent();
                }
            })
            .WithTags("HighScores")
            .WithName("UploadMarbleRaceGhost")
            .WithSummary("Offer a verified faster world-record ghost replay")
            .Produces<MarbleRaceGhostDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .RequireRateLimiting("highscores");

        // ── Anonymous OpenTelemetry race diagnostics beacon (#20) ──
        app.MapPost("/marblerace/telemetry",
            (MarbleRaceTelemetryRequest request) =>
            {
                var safeTheme = (request.Theme ?? "unknown") switch
                {
                    "neon" or "glacier" or "foundry" or "jungle" or "desert" => request.Theme!,
                    _ => "other",
                };
                var stepMs = Math.Clamp(double.IsFinite(request.StepMs) ? request.StepMs : 0, 0, 500);
                var elim = Math.Clamp(request.Eliminated, 0, 101);
                var tags = new KeyValuePair<string, object?>("theme", safeTheme);
                RacesCompleted.Add(1, tags);
                SetpieceEliminations.Add(elim, tags);
                if (stepMs > 0) PhysicsStepMs.Record(stepMs, tags);
                return Results.NoContent();
            })
            .WithTags("HighScores")
            .WithName("RecordMarbleRaceTelemetry")
            .WithSummary("Record sanitized anonymous PoMarbleRace performance metrics")
            .Produces(StatusCodes.Status204NoContent)
            .RequireRateLimiting("highscores");

        return app;
    }
}

/// <summary>
/// Source-generated logging for the score path. This slice previously logged nothing, so a save
/// that threw surfaced only as an unattributed 500 — which is how a leaderboard that rejected
/// every single submission stayed unnoticed.
/// </summary>
internal static partial class MarbleRaceLog
{
    [LoggerMessage(Level = LogLevel.Information,
        Message = "MarbleRace score saved user={UserId} guest={IsGuest} score={Score}")]
    public static partial void ScoreSaved(ILogger logger, string userId, bool isGuest, int score);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "MarbleRace score rejected: {Score} outside [{Min}, {Max}]")]
    public static partial void ScoreRejected(ILogger logger, int score, int min, int max);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "MarbleRace run unverifiable map={MapId} races={Races}")]
    public static partial void RunUnverifiable(ILogger logger, int mapId, int races);

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "MarbleRace claimed {Claimed} but its races add up to {Recomputed}; storing the recomputed total")]
    public static partial void ClaimMismatch(ILogger logger, int claimed, int recomputed);
}

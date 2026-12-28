using PoMiniGames.Shared.Dtos;
using System.Text.Json.Serialization;
// Alias, not a namespace import: PoMiniGames.Client.Models mirrors several other Domain
// types by name, so importing the namespace wholesale would make them all ambiguous.
using PoMiniGames.Client.Models;
using PoMiniGames.Shared.Games;

using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;

namespace PoMiniGames.Client.Services.Http;

/// <summary>
/// Source-generated <see cref="JsonSerializerContext"/> for the DTOs exchanged by
/// <see cref="ApiService"/>. Using generated metadata for these hot leaderboard/stats
/// payloads avoids the reflection-based serializer's per-type startup cost and is trim/AOT
/// friendly (no IL2026). It is chained ahead of a reflection fallback in
/// <see cref="ApiService"/>, so any type not listed here still serializes correctly — this
/// is an additive fast path, not a wire-format change.
/// </summary>
[JsonSerializable(typeof(List<PendingScore>))]
[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    PropertyNameCaseInsensitive = true,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    UseStringEnumConverter = true)]
// CSRF: AntiforgeryHandler deserializes the token endpoint's payload through this
// context so the token fetch stays trim-safe (it runs on the WASM HttpClient pipeline).
[JsonSerializable(typeof(AntiforgeryTokenDto))]
// /health status page
[JsonSerializable(typeof(HealthReportDto))]
// /diag page (GET /api/diag)
[JsonSerializable(typeof(PoMiniGames.Shared.Diagnostics.DiagReportDto))]
[JsonSerializable(typeof(ProblemDetailsDto))]
// Score integrity + account data. Source-generated like everything else on this path:
// the mint runs on the WASM HttpClient pipeline and the erase result is read back on the
// profile page, both of which the trim analyzer sees.
[JsonSerializable(typeof(PlaySessionTicketDto))]
[JsonSerializable(typeof(AccountDeletionDto))]
// Stats + leaderboards
[JsonSerializable(typeof(PlayerStatsDto))]
[JsonSerializable(typeof(PlayerStatsDto[]))]
[JsonSerializable(typeof(PlayerStats))]
[JsonSerializable(typeof(AdaptiveRating))]
[JsonSerializable(typeof(MarbleRaceHighScore))]
[JsonSerializable(typeof(MarbleRaceHighScore[]))]
[JsonSerializable(typeof(MarbleRaceHighScoreRequest))]
[JsonSerializable(typeof(MarbleRaceRecordRequest))]
[JsonSerializable(typeof(MarbleRaceGhostDto))]
[JsonSerializable(typeof(MarbleRaceGhostUploadRequest))]
[JsonSerializable(typeof(MarbleRaceTelemetryRequest))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.MarbleRaceMapRecord[]))]
// PoCabinet: the leaderboard ratchets on lap time;
// the request shape carries only the score + the circuit id and position,
// identity is resolved server-side.
[JsonSerializable(typeof(PoCabinetHighScoreRequest))]
[JsonSerializable(typeof(PoBrawlHighScore))]
[JsonSerializable(typeof(PoBrawlHighScore[]))]
// Single entry only — the client POSTs ladder progress but never reads the board back
// (the unified /api/leaderboards/pobrawl route serves it), so no array registration.
[JsonSerializable(typeof(PoBrawlLadderEntry))]
[JsonSerializable(typeof(FighterBoutResultRequest))]
[JsonSerializable(typeof(FighterRating[]))]
[JsonSerializable(typeof(PoFighterBout[]))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PoVoxelStrikeHighScore))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PoVoxelStrikeHighScore[]))]
[JsonSerializable(typeof(PoVoxelStrikeRunRequest))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PoMuleHighScore))]
[JsonSerializable(typeof(PoMuleRunRequest))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PoZombieHighScore))]
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PoZombieHighScore[]))]
[JsonSerializable(typeof(PoZombieRunRequest))]
[JsonSerializable(typeof(PoCapitolReportCardRequest))]
[JsonSerializable(typeof(PendingPlayerStats))]
[JsonSerializable(typeof(LeaderboardEntryDto))]
[JsonSerializable(typeof(GameLeaderboardDto))]
[JsonSerializable(typeof(GameLeaderboardDto[]))]
// Matches
[JsonSerializable(typeof(MatchRecordRequest))]
[JsonSerializable(typeof(MatchRecordDto))]
[JsonSerializable(typeof(MatchRecordDto[]))]
// PoFunQuiz
[JsonSerializable(typeof(QuizQuestion))]
[JsonSerializable(typeof(List<QuizQuestion>))]
[JsonSerializable(typeof(FunQuizLeaderboardRow))]
[JsonSerializable(typeof(List<FunQuizLeaderboardRow>))]
[JsonSerializable(typeof(FunQuizLeaderboardRow[]))]
[JsonSerializable(typeof(FunQuizLeaderboardSubmission))]
// PoRacer
[JsonSerializable(typeof(PoRacerScoreDto))]
[JsonSerializable(typeof(List<PoRacerScoreDto>))]
// PoBrawlOnline: the 1v1 result ingest (write only; it answers 204).
[JsonSerializable(typeof(PoMiniGames.Shared.Games.PoBrawlMatchResultDto))]
// PoBrawl cross-device ladder progress.
[JsonSerializable(typeof(PoMiniGames.Shared.Games.PoBrawlProgressDto))]
// PoBrawl fighter dossiers (anonymous read).
[JsonSerializable(typeof(List<PoMiniGames.Shared.Games.PoBrawlDossierDto>))]
// Player Card & Online MMR
[JsonSerializable(typeof(PoMiniGames.Domain.Models.PlayerCardDto))]
// Live lobby occupancy (GET /api/lobbies/status)
[JsonSerializable(typeof(LobbyPresenceDto))]
[JsonSerializable(typeof(LobbyPresenceDto[]))]
internal sealed partial class ApiJsonContext : JsonSerializerContext
{
}

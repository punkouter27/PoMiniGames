using Microsoft.Extensions.Caching.Memory;
using PoMiniGames.Features.PoBrawl.Online;
using PoMiniGames.Features.PoCabinet;
using PoMiniGames.Features.PoCoupleQuiz;
using PoMiniGames.Features.PoFunQuiz;
using PoMiniGames.Features.PoMarbleRace;
using PoMiniGames.Features.PoRacer;
using PoMiniGames.Features.PoVoxelStrike;
using PoMiniGames.Features.Shared.TurnMatch;
using PoMiniGames.Shared.Dtos;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.Shared.Lobby;

/// <summary>
/// Read-only live occupancy summary across all nine shared multiplayer lobbies so the Home hub
/// can display waiting-player badges on Online mode chips without opening nine SignalR sockets.
/// </summary>
internal static class LobbyStatusEndpoints
{
    private static readonly TimeSpan CacheTtl = TimeSpan.FromSeconds(3);
    private const string CacheKey = "lobbies:status";

    public static IEndpointRouteBuilder MapLobbyStatusEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/lobbies/status", (
            IMemoryCache cache,
            TurnLobbyRoom<ConnectFiveHub> connectFive,
            TurnLobbyRoom<TicTacToeHub> ticTacToe,
            CoupleQuizLobbyRoom coupleQuiz,
            FunQuizLobbyRoom funQuiz,
            PoRacerLobbyService racer,
            PoCabinetLobbyService cabinet,
            PoVoxelStrikeLobbyService voxelStrike,
            PoBrawlLobbyService brawl,
            PoMarbleRaceLobbyService marbleRace) =>
        {
            var snapshot = cache.GetOrCreate(CacheKey, entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = CacheTtl;
                return new[]
                {
                    Snapshot("connectfive", connectFive),
                    Snapshot("tictactoe", ticTacToe),
                    Snapshot("couplequiz", coupleQuiz),
                    Snapshot("funquiz", funQuiz),
                    Snapshot("poracer", racer),
                    Snapshot("pocabinet", cabinet),
                    Snapshot("povoxelstrike", voxelStrike),
                    Snapshot("pobrawl", brawl),
                    Snapshot("pomarblerace", marbleRace),
                };
            });

            return Results.Ok(snapshot);
        })
        .WithTags("Multiplayer")
        .WithName("GetLobbyStatus")
        .WithSummary("Live player occupancy for every shared multiplayer lobby")
        .RequireRateLimiting("leaderboard-read")
        .Produces<LobbyPresenceDto[]>(StatusCodes.Status200OK);

        return app;
    }

    private static LobbyPresenceDto Snapshot<TPlayer>(string gameKey, LobbyRoom<TPlayer> room)
        where TPlayer : class, ILobbyPlayer
    {
        var state = room.State;
        return new LobbyPresenceDto(gameKey, state.Players.Count, state.MaxPlayers, state.InProgress);
    }
}

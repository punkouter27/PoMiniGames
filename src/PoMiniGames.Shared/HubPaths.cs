namespace PoMiniGames.Shared;

/// <summary>
/// Every SignalR hub's path, in one place for both sides: the server maps <c>"/" + path</c>
/// (<c>EndpointRouteExtensions</c>) and the client connects to the path relative to the API base.
/// One shape, <c>hubs/{game}/{role}</c>: <c>lobby</c> is the shared one-lobby-per-game hub, and the
/// in-game hub is named for what it carries (<c>match</c>, <c>race</c>, <c>game</c>, <c>lockstep</c>).
/// </summary>
public static class HubPaths
{
    public const string ConnectFiveLobby = "hubs/connectfive/lobby";
    public const string ConnectFiveMatch = "hubs/connectfive/match";
    public const string TicTacToeLobby = "hubs/tictactoe/lobby";
    public const string TicTacToeMatch = "hubs/tictactoe/match";
    public const string CoupleQuizLobby = "hubs/couplequiz/lobby";
    public const string CoupleQuizGame = "hubs/couplequiz/game";
    public const string FunQuizLobby = "hubs/funquiz/lobby";
    public const string FunQuizGame = "hubs/funquiz/game";
    public const string PoRacerLobby = "hubs/poracer/lobby";
    public const string PoRacerRace = "hubs/poracer/race";
    public const string PoCabinetLobby = "hubs/pocabinet/lobby";
    public const string PoCabinetRace = "hubs/pocabinet/race";
    public const string PoVoxelStrikeLobby = "hubs/povoxelstrike/lobby";
    public const string PoVoxelStrikeLockstep = "hubs/povoxelstrike/lockstep";
    public const string PoBrawlLobby = "hubs/pobrawl/lobby";
    public const string PoBrawlMatch = "hubs/pobrawl/match";
    public const string PoMarbleRaceLobby = "hubs/pomarblerace/lobby";
    public const string PoMarbleRaceRace = "hubs/pomarblerace/race";
}

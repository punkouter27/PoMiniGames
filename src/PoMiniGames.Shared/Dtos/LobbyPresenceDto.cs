namespace PoMiniGames.Shared.Dtos;

/// <summary>
/// Live occupancy snapshot for one game's shared online lobby, surfaced on the Home hub's
/// Online mode chips so players can spot active rooms before clicking in.
/// </summary>
public sealed record LobbyPresenceDto(
    string GameKey,
    int Players,
    int MaxPlayers,
    bool InProgress);

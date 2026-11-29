using FluentAssertions;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Shared;
using Xunit;

namespace PoMiniGames.Unit.Features.Shared;

public sealed class HubPathsTests
{
    /// <summary>
    /// The turn games derive their lobby from the match hub's path. After the /hubs/{game}/{role}
    /// rename that derivation still said "/lobby-hub", and every online Connect Five and
    /// Tic-Tac-Toe lobby got a 405 on negotiate (caught by OnlineModesUiTests, 2026-11-29).
    /// </summary>
    [Theory]
    [InlineData(HubPaths.ConnectFiveMatch, HubPaths.ConnectFiveLobby)]
    [InlineData(HubPaths.TicTacToeMatch, HubPaths.TicTacToeLobby)]
    public void TurnGames_DeriveTheMappedLobbyHub(string match, string lobby) =>
        OnlineTurnSession.LobbyPathFor(match).Should().Be(lobby);

    [Fact]
    public void EveryHub_IsUnderHubs_AndUnique()
    {
        var paths = typeof(HubPaths).GetFields().Select(f => (string)f.GetRawConstantValue()!).ToList();
        paths.Should().OnlyContain(p => p.StartsWith("hubs/", StringComparison.Ordinal) && p.Split('/').Length == 3);
        paths.Should().OnlyHaveUniqueItems();
    }
}

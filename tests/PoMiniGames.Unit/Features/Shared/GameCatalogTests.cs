using FluentAssertions;
using PoMiniGames.Client.Models;
using PoMiniGames.Client.Services.Play;
using Xunit;

namespace PoMiniGames.Unit.Features.Shared;

public sealed class GameCatalogTests
{
    /// <summary>The home card shows the description on one line: a short promise, not a paragraph.</summary>
    [Fact]
    public void EveryGame_HasAOneLineDescription()
    {
        foreach (var game in GameCatalog.All)
        {
            game.Description.Should().NotBeNullOrWhiteSpace(because: $"{game.Title} needs a home-card line");
            game.Description.Length.Should().BeLessThanOrEqualTo(60, because: $"{game.Title}'s line must fit one row");
        }
    }

    /// <summary>The home page's Continue link resolves the stored page, and ignores what is not a game.</summary>
    [Theory]
    [InlineData("pobrawl/1player", true)]
    [InlineData("pobrawl", true)]
    [InlineData("profile", false)]
    [InlineData("nosuchgame/1player", false)]
    public void PlayKeyForPath_DecidesWhatContinueCanOpen(string path, bool isGame) =>
        (GameStatsService.PlayKeyForPath(path) is not null).Should().Be(isGame);
}

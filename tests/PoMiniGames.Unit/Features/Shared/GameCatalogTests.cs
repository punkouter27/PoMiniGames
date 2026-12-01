using FluentAssertions;
using PoMiniGames.Client.Models;
using PoMiniGames.Client.Services.Play;
using Xunit;

namespace PoMiniGames.Unit.Features.Shared;

public sealed class GameCatalogTests
{
    /// <summary>The home card shows the description on one line: a short promise, not a paragraph.</summary>
    [Fact]
    public void EveryGame_HasAOneLineDescription_AndContinueOpensOnlyGames()
    {
        (GameStatsService.PlayKeyForPath("pobrawl/1player") is not null).Should().BeTrue();
        (GameStatsService.PlayKeyForPath("pobrawl") is not null).Should().BeTrue();
        (GameStatsService.PlayKeyForPath("profile") is not null).Should().BeFalse();
        (GameStatsService.PlayKeyForPath("nosuchgame/1player") is not null).Should().BeFalse();

        foreach (var game in GameCatalog.All)
        {
            game.Description.Should().NotBeNullOrWhiteSpace(because: $"{game.Title} needs a home-card line");
            game.Description.Length.Should().BeLessThanOrEqualTo(60, because: $"{game.Title}'s line must fit one row");
        }
    }
}

using FluentAssertions;
using PoMiniGames.Client.Services.Play;

namespace PoMiniGames.Unit.Features.Shared;

/// <summary>
/// The two pure halves of the profile's progress: which game a page address counts a
/// session for (GameShell counts every game through it), and the achievement rules.
/// </summary>
public sealed class ProfileProgressTests
{
    [Fact]
    public void PlayKeyForPath_ResolvesTheCatalogueGame_AndAchievementsUnlockExactlyAtTheirThreshold()
    {
        foreach (var (path, expected) in new (string, string?)[]
        {
            ("pomule/1player?kiosk=2", "pomule"),
            ("/poecosystem/demo", "poecosystem"),
            ("sandplayground/1player", "sandplayground"),
            ("pocabinet/multi#lobby", "pocabinet"),
            ("funquiz/multi", "pofunquiz"),
            ("couplequiz", "pocouplequiz"),
            ("profile", null),
            ("", null),
        })
            GameStatsService.PlayKeyForPath(path).Should().Be(expected);

        foreach (var (id, fact, value, expected) in AchievementRows)
            Achievement_UnlocksExactlyAtItsThreshold(id, fact, value, expected);
    }

    private static readonly (string, string, int, bool)[] AchievementRows =
    [
        ("first-win", nameof(AchievementFacts.Wins), 0, false),
        ("first-win", nameof(AchievementFacts.Wins), 1, true),
        ("wins-50", nameof(AchievementFacts.Wins), 49, false),
        ("hot-streak", nameof(AchievementFacts.Streak), 3, true),
        ("rising-star", nameof(AchievementFacts.TopElo), 1399, false),
        ("explorer", nameof(AchievementFacts.GamesTried), 5, true),
        ("three-days", nameof(AchievementFacts.DayStreak), 3, true),
        ("contender", nameof(AchievementFacts.BrawlClears), 1, true),
        ("podium", nameof(AchievementFacts.BestBoardRank), 3, true),
        ("number-one", nameof(AchievementFacts.BestBoardRank), 2, false),
        ("nature-watcher", nameof(AchievementFacts.SimSessions), 1, true),
    ];

    private static void Achievement_UnlocksExactlyAtItsThreshold(string id, string fact, int value, bool expected)
    {
        var facts = fact switch
        {
            nameof(AchievementFacts.Wins) => new AchievementFacts { Wins = value },
            nameof(AchievementFacts.Streak) => new AchievementFacts { Streak = value },
            nameof(AchievementFacts.TopElo) => new AchievementFacts { TopElo = value },
            nameof(AchievementFacts.GamesTried) => new AchievementFacts { GamesTried = value },
            nameof(AchievementFacts.DayStreak) => new AchievementFacts { DayStreak = value },
            nameof(AchievementFacts.BrawlClears) => new AchievementFacts { BrawlClears = value },
            nameof(AchievementFacts.BestBoardRank) => new AchievementFacts { BestBoardRank = value },
            nameof(AchievementFacts.SimSessions) => new AchievementFacts { SimSessions = value },
            _ => throw new ArgumentOutOfRangeException(nameof(fact)),
        };

        AchievementService.All.Single(a => a.Id == id).IsMet(facts).Should().Be(expected);

        // Nothing is earned from a blank slate, and every id is unique.
        AchievementService.All.Should().OnlyContain(a => !a.IsMet(new AchievementFacts()));
        AchievementService.All.Select(a => a.Id).Should().OnlyHaveUniqueItems();
    }
}

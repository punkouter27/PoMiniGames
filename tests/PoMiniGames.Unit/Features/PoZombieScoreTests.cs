using PoMiniGames.Domain.Models;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Domain.Services;
using Xunit;

namespace PoMiniGames.Unit.Features;

public sealed class PoZombieScoreTests
{
    [Fact]
    public void GameKey_ResolvesPoZombie()
    {
        var key = GameKey.Parse("pozombie");
        Assert.Equal(GameKey.PoZombie, key);
        Assert.Equal("pozombie", key.Value);
        Assert.NotNull(ScoreRules.For(GameKey.PoZombie));
    }

    [Fact]
    public void Validate_AcceptsValidRun()
    {
        var errors = PoZombieScore.Validate(score: 4_250, wave: 4, kills: 21, headshots: 9, survivalSeconds: 61.5);
        Assert.Empty(errors);
    }

    [Theory]
    [InlineData(-1, 1, 0, 0, 10)]
    [InlineData(500_001, 1, 0, 0, 10)]
    [InlineData(100, 0, 1, 0, 10)]
    [InlineData(100, 2, 3, 4, 20)]
    [InlineData(100, 1, 1, 0, -5)]
    public void Validate_RejectsInvalidRuns(int score, int wave, int kills, int headshots, double seconds)
    {
        var errors = PoZombieScore.Validate(score, wave, kills, headshots, seconds);
        Assert.NotEmpty(errors);
    }
}

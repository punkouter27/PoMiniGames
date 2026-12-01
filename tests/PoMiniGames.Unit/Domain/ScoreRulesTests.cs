using FluentAssertions;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Domain.Services;

namespace PoMiniGames.Unit;

/// <summary>
/// Unit tests for the two server-side judgements every public board depends on:
/// <see cref="ScoreRules"/> (is this score possible?) and
/// <see cref="DisplayNameSanitizer"/> (may this name be shown?).
/// </summary>
public sealed class ScoreRulesTests
{
    [Theory]
    // Time boards: the claimed duration cannot exceed the session that produced it.
    [InlineData("pobrawl", 12.4, 60, ScoreVerdict.Plausible)]
    [InlineData("pobrawl", 12.4, 6, ScoreVerdict.Impossible)]
    [InlineData("pobrawl", 0.2, 60, ScoreVerdict.OutOfRange)]
    [InlineData("pobrawl", 1.2, 60, ScoreVerdict.OutOfRange)]     // under the engine's fastest real KO
    [InlineData("pobrawl", 1.8, 60, ScoreVerdict.Plausible)]      // a perfect-guard counter one-shot
    [InlineData("pobrawl", 700, 800, ScoreVerdict.OutOfRange)]
    [InlineData("poracer", 1.0, 1, ScoreVerdict.TooFast)]
    // Point boards: a rate ceiling, plus the absolute range.
    [InlineData("pomarblerace", 100, 60, ScoreVerdict.Plausible)]
    [InlineData("pomarblerace", 100_001, 2, ScoreVerdict.Impossible)]
    [InlineData("pomarblerace", 1_000_001, 600, ScoreVerdict.OutOfRange)]
    [InlineData("pomarblerace", double.NaN, 60, ScoreVerdict.OutOfRange)]
    [InlineData("pomule", 15_000, 1_500, ScoreVerdict.Plausible)]
    [InlineData("pomule", 15_000, 90, ScoreVerdict.Plausible)]    // resumed for the last month only
    [InlineData("pomule", 500_001, 1_500, ScoreVerdict.OutOfRange)]
    [InlineData("pomule", -1, 1_500, ScoreVerdict.OutOfRange)]
    // A board with no rules is never judged.
    [InlineData("poecosystem", int.MaxValue, 0, ScoreVerdict.Plausible)]
    [InlineData("pocapitol", 0, 0, ScoreVerdict.Plausible)]
    public void CheckAgainstSession_JudgesScoreAgainstElapsedTime(
        string game, double score, double elapsedSeconds, ScoreVerdict expected)
    {
        ScoreRules.CheckAgainstSession(GameKey.Parse(game), score, TimeSpan.FromSeconds(elapsedSeconds))
            .Should().Be(expected);
    }

    [Theory]
    [InlineData("Alice", DisplayNameVerdict.Accepted, null, "Alice")]
    // "ass" is blocked only as a whole token, never as a substring.
    [InlineData("Cassandra", DisplayNameVerdict.Accepted, null, "Cassandra")]
    // "as" squeezes to the same letters as "ass" but is an ordinary word.
    [InlineData("Cool As Ice", DisplayNameVerdict.Accepted, null, "Cool As Ice")]
    // Leet is undone for matching only; the stored name keeps it.
    [InlineData("L33T Player", DisplayNameVerdict.Accepted, null, "L33T Player")]
    [InlineData("  Bob   Smith ", DisplayNameVerdict.Sanitized, null, "Bob Smith")]
    // Full-width look-alikes fold onto ASCII; zero-width padding is dropped.
    [InlineData("Ａｌｉｃｅ", DisplayNameVerdict.Sanitized, null, "Alice")]
    [InlineData("Al​ice", DisplayNameVerdict.Sanitized, null, "Alice")]
    [InlineData("ABCDEFGHIJKLMNOPQRSTUVWXYZ1234", DisplayNameVerdict.Sanitized, null, "ABCDEFGHIJKLMNOPQRSTUVWX")]
    [InlineData(null, DisplayNameVerdict.Rejected, "empty", "Guest")]
    [InlineData("   ", DisplayNameVerdict.Rejected, "empty", "Guest")]
    [InlineData("A", DisplayNameVerdict.Rejected, "too-short", "Guest")]
    [InlineData("---", DisplayNameVerdict.Rejected, "no-letters", "Guest")]
    [InlineData("sh1t", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("f u c k", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("fuuuuck", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("cunt", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("Admin", DisplayNameVerdict.Rejected, "reserved", "Guest")]
    // Listed words that contain a doubled letter, and stretched spellings of them.
    [InlineData("ass", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("asss", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("b00bs", DisplayNameVerdict.Rejected, "blocked", "Guest")]
    [InlineData("root", DisplayNameVerdict.Rejected, "reserved", "Guest")]
    [InlineData("Staff", DisplayNameVerdict.Rejected, "reserved", "Guest")]
    public void Sanitize_JudgesNames_KeepingPublishableOnesAndReturningTheFallbackForTheRest(
        string? raw, DisplayNameVerdict verdict, string? reason, string stored)
    {
        var result = DisplayNameSanitizer.Sanitize(raw, "Guest");

        result.Verdict.Should().Be(verdict);
        if (verdict == DisplayNameVerdict.Rejected)
            result.Reason.Should().Be(reason);
        result.Value.Should().Be(stored);
    }

    [Theory]
    [InlineData(1000, 1000, false, 16)]  // even match, K = 32
    [InlineData(1000, 1000, true, 0)]
    [InlineData(1000, 1400, false, 29)]  // upset win
    [InlineData(1400, 1000, true, -13)]  // a draw against a weaker fighter costs rating
    public void PairwiseElo_Delta_IsZeroSumAndFloored(int sideA, int sideB, bool isDraw, int expected)
    {

        PairwiseEloCalculator.Delta(sideA, sideB, isDraw).Should().Be(expected);
        // The floor wins over conservation: a fighter at the floor absorbs less than the loss.
        PairwiseEloCalculator.ApplyDelta(105, -12).Should().Be(100);
    }
}

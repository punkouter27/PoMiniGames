using FluentAssertions;
using PoMiniGames.Features.PoFunQuiz;

namespace PoMiniGames.Unit.Features.PoFunQuiz;

/// <summary>
/// Tests for the PoFunQuiz domain models — pure logic, no I/O.
/// </summary>
/// <remarks>
/// Streak accumulation is one theory parameterized over (consecutive correct count,
/// expected streak bonus); session scoring is another.
/// </remarks>
public sealed class FunQuizModelsTests
{
    [Fact]
    public void Models_MapDifficulty_AccumulateStreakAndSpeedBonuses_ResolveTies_AndTimeSessions()
    {
        // BasePoints maps difficulty.
        foreach (var (difficulty, expected) in new[] { (DifficultyLevel.Easy, 1), (DifficultyLevel.Medium, 2), (DifficultyLevel.Hard, 3) })
        {
            new QuizQuestion { Difficulty = difficulty }.BasePoints.Should().Be(expected);
        }

        // Streak bonus accumulates per correct answer: (consecutive correct, expected streak bonus).
        foreach (var (consecutiveCorrect, expectedStreak) in new[]
        {
            (0, 0), // no streak yet
            (1, 0), // 1 correct -> no streak bonus
            (2, 1), // streak of 2 -> +1 (tier 2+)
            (3, 2), // streak of 3 -> +2 (tier 3+)
            (4, 2), // streak of 4 -> +2 (still tier 3+, not yet 5+)
            (5, 3), // streak of 5 -> +3 (tier 5+)
        })
        {
            var s = new PlayerScoreState();
            for (int i = 0; i < consecutiveCorrect; i++)
            {
                s.ApplyCorrectAnswer(basePoints: 2, speedMultiplier: 1.0);
            }
            s.StreakBonus.Should().Be(expectedStreak);
            s.BaseScore.Should().Be(consecutiveCorrect * 2);
            // CurrentStreak is independent: always equals consecutiveCorrect.
            s.CurrentStreak.Should().Be(consecutiveCorrect);
        }

        // Speed bonus adds extra points: (multiplier, expected bonus).
        foreach (var (speedMultiplier, expectedBonus) in new[]
        {
            (1.0, 0), // baseline speed -> no bonus
            (2.0, 2), // 2 x (2 - 1) = 2
            (1.5, 1), // 2 x (1.5 - 1) = 1
            (0.5, 0), // below baseline -> no bonus (clamped at 0)
        })
        {
            var s = new PlayerScoreState();
            s.ApplyCorrectAnswer(basePoints: 2, speedMultiplier: speedMultiplier);
            s.SpeedBonus.Should().Be(expectedBonus);
        }

        // Score and winner resolve ties.
        foreach (var (p1Score, p2Score, expectTie, expectedWinnerName) in new (int, int, bool, string?)[]
        {
            (10, 10, true, null), // tie
            (15, 8, false, "A"),  // P1 wins
            (8, 15, false, "B"),  // P2 wins
            (0, 0, true, null),   // zero-tie
        })
        {
            var session = new GameSession
            {
                Player1 = new Player { Name = "A" },
                Player2 = new Player { Name = "B" },
            };
            session.Player1State.SetBaseScore(p1Score);
            session.Player2State.SetBaseScore(p2Score);
            session.IsTie.Should().Be(expectTie);
            session.Winner?.Name.Should().Be(expectedWinnerName);
        }

        // Duration respects start and end time: (start ms, end ms, expected seconds).
        foreach (var (startMs, endMs, expectedSeconds) in new[]
        {
            (0, 0, 0),        // zero until EndTime set
            (1000, 46000, 45), // 45s span
            (5000, 5000, 0),   // same instant
        })
        {
            var session = new GameSession();
            session.StartTime = DateTime.UtcNow.AddMilliseconds(startMs);
            session.EndTime = DateTime.UtcNow.AddMilliseconds(endMs);
            session.Duration.Should().BeCloseTo(TimeSpan.FromSeconds(expectedSeconds), TimeSpan.FromMilliseconds(50));
        }
    }

    [Theory]
    [InlineData(QuestionCategory.Science, 12)]
    [InlineData(QuestionCategory.General, 5)]
    [InlineData(QuestionCategory.History, 8)]
    public async Task FunQuizQuestionService_ReturnsRequestedCount(QuestionCategory category, int count)
    {
        var q = await new FunQuizQuestionService().GetQuestionsAsync(category, count, TestContext.Current.CancellationToken);
        q.Should().HaveCount(count);
        q.Should().AllSatisfy(question =>
        {
            question.Text.Should().NotBeNullOrWhiteSpace();
            question.Options.Should().HaveCount(4);
            question.CorrectOptionIndex.Should().BeInRange(0, 3);
        });
    }
}

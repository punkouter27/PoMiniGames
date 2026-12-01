using FluentAssertions;
using PoMiniGames.Client.Services.Play;

namespace PoMiniGames.Unit.Features.Identity;

public class PlayerInitialsTests
{
    [Theory]
    [InlineData("abc", "ABC")]
    [InlineData("XYZ", "XYZ")]
    [InlineData("a1b2c3", "ABC")]
    [InlineData("  p o m  ", "POM")]
    [InlineData("abcd", "ABC")]
    // Fewer than three letters: three blank spaces.
    [InlineData(null, "   ")]
    [InlineData("", "   ")]
    [InlineData("   ", "   ")]
    [InlineData("ab", "   ")]
    [InlineData("123", "   ")]
    [InlineData("a1", "   ")]
    public void NormalizeInitials_ReturnsUppercaseThreeLetters_OrThreeBlankSpaces(string? input, string expected)
    {
        PlayerNameService.NormalizeInitials(input).Should().Be(expected);
    }
}

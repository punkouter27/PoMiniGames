using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using PoMiniGames.Domain.Models;
using Xunit;

namespace PoMiniGames.Integration.Features.Account;

public sealed class PlayerCardEndpointsTests : IClassFixture<TestWebApplicationFactory>
{
    private readonly HttpClient _client;

    public PlayerCardEndpointsTests(TestWebApplicationFactory factory)
    {
        _client = factory.CreateClient();
    }

    [Fact]
    public async Task GetPlayerCard_ReturnsOk_WithValidDtoStructure()
    {
        var ct = TestContext.Current.CancellationToken;
        var response = await _client.GetAsync("/api/player/card?name=TestSpeedster", ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);

        // The API writes enums as strings, so the default reader options cannot parse the tier.
        var card = await response.Content.ReadFromJsonAsync<PlayerCardDto>(new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web)
        {
            Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
        }, ct);
        card.Should().NotBeNull();
        card!.DisplayName.Should().Be("TestSpeedster");
        card.Mmr.Should().Be(OnlineMmrCalculator.SeedMmr);
        card.Tier.Should().Be(OnlineRankTier.Silver);
        card.TierName.Should().Be("Silver");
        card.TierColorHex.Should().Be("#c0c0c0");
        card.Initials.Should().Be("TE");
    }

    [Fact]
    public async Task GetOnlineMmrLeaderboard_ReturnsOk_WithLeaderboardDto()
    {
        var ct = TestContext.Current.CancellationToken;
        var response = await _client.GetAsync("/api/leaderboards/online-mmr", ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);

        var board = await response.Content.ReadFromJsonAsync<GameLeaderboardDto>(ct);
        board.Should().NotBeNull();
        board!.GameKey.Should().Be("online-mmr");
        board.Title.Should().Be("Online MMR");
        board.Unit.Should().Be("MMR");
        board.HigherIsBetter.Should().BeTrue();
    }
}

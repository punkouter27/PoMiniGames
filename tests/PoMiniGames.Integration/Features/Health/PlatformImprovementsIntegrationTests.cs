using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using PoMiniGames.Shared.Dtos;

namespace PoMiniGames.Integration;

public sealed class PlatformImprovementsIntegrationTests : IClassFixture<TestWebApplicationFactory>
{
    private readonly HttpClient _client;

    public PlatformImprovementsIntegrationTests(TestWebApplicationFactory factory)
    {
        _client = factory.CreateClient();
    }

    [Fact]
    public async Task SecurityHeaders_AllowSameOriginCameraForPoFighterStudio()
    {
        var ct = TestContext.Current.CancellationToken;
        using var response = await _client.GetAsync("/health/live", ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.TryGetValues("Permissions-Policy", out var values).Should().BeTrue();
        string.Join(",", values!).Should().Contain("camera=(self)");
    }

    [Fact]
    public async Task LobbyStatus_ReturnsAllNineSharedMultiplayerLobbies()
    {
        var ct = TestContext.Current.CancellationToken;
        var lobbies = await _client.GetFromJsonAsync<LobbyPresenceDto[]>("/api/lobbies/status", ct);
        lobbies.Should().NotBeNull();
        lobbies!.Select(l => l.GameKey).Should().Contain(
        [
            "connectfive", "tictactoe", "couplequiz", "funquiz",
            "poracer", "pocabinet", "povoxelstrike", "pobrawl", "pomarblerace",
        ]);
        lobbies.Should().OnlyContain(l => l.MaxPlayers >= 2 && l.Players >= 0);
    }

    [Fact]
    public async Task UnifiedLeaderboards_RespondWithNormalizedBoards()
    {
        var ct = TestContext.Current.CancellationToken;
        using var response = await _client.GetAsync("/api/leaderboards?limit=3", ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var json = await response.Content.ReadAsStringAsync(ct);
        using var doc = JsonDocument.Parse(json);
        doc.RootElement.ValueKind.Should().Be(JsonValueKind.Array);
        doc.RootElement.GetArrayLength().Should().BeGreaterThanOrEqualTo(8);
    }
}

using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using FluentAssertions;
using PoMiniGames.Features.PoZombie;

namespace PoMiniGames.Integration.Features.PoZombie;

public sealed class PoZombieEndpointsTests : IClassFixture<TestWebApplicationFactory>
{
    private readonly HttpClient _client;

    public PoZombieEndpointsTests(TestWebApplicationFactory factory)
    {
        _client = factory.CreateClient();
    }

    private async Task AttachAntiforgeryAsync(CancellationToken ct)
    {
        if (_client.DefaultRequestHeaders.Contains("X-CSRF-TOKEN")) return;
        var resp = await _client.GetAsync("/api/auth/antiforgery-token", ct);
        resp.StatusCode.Should().Be(HttpStatusCode.OK);
        var json = await resp.Content.ReadFromJsonAsync<JsonObject>(ct);
        var token = json!["token"]!.GetValue<string>();
        _client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", token);
        if (resp.Headers.TryGetValues("Set-Cookie", out var cookies))
        {
            var pair = string.Join("; ", cookies.Select(c => c.Split(';')[0]));
            _client.DefaultRequestHeaders.Add("Cookie", pair);
        }
    }

    private async Task<string> MintPlaySessionAsync(CancellationToken ct)
    {
        var resp = await _client.PostAsync("/api/play/sessions/pozombie", null, ct);
        resp.StatusCode.Should().Be(HttpStatusCode.OK);
        var json = await resp.Content.ReadFromJsonAsync<JsonObject>(ct);
        return json!["token"]!.GetValue<string>();
    }

    [Fact]
    public async Task PostHighScore_RejectsInvalidPayload()
    {
        var ct = TestContext.Current.CancellationToken;
        await AttachAntiforgeryAsync(ct);
        // Headshots > kills must fail validation with 400.
        var bad = new PoZombieRunRequest(Score: 500, Wave: 1, Kills: 2, Headshots: 5, SurvivalSeconds: 18.0);
        var resp = await _client.PostAsJsonAsync("/api/pozombie/highscores", bad, ct);
        resp.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task PostHighScore_AndLeaderboard_ReturnNormalizedEntry()
    {
        var ct = TestContext.Current.CancellationToken;
        await AttachAntiforgeryAsync(ct);
        var sessionToken = await MintPlaySessionAsync(ct);
        await Task.Delay(120, ct);

        using var req = new HttpRequestMessage(HttpMethod.Post, "/api/pozombie/highscores")
        {
            Content = JsonContent.Create(new PoZombieRunRequest(Score: 2_400, Wave: 3, Kills: 14, Headshots: 6, SurvivalSeconds: 47.5)),
        };
        req.Headers.Add("X-Play-Session", sessionToken);

        var postResp = await _client.SendAsync(req, ct);
        postResp.StatusCode.Should().Be(HttpStatusCode.Created);

        var created = await postResp.Content.ReadFromJsonAsync<JsonObject>(ct);
        created.Should().NotBeNull();
        created!["score"]!.GetValue<int>().Should().Be(2_400);
        created["wave"]!.GetValue<int>().Should().Be(3);
        created["kills"]!.GetValue<int>().Should().Be(14);
        created["headshots"]!.GetValue<int>().Should().Be(6);

        var boardResp = await _client.GetAsync("/api/leaderboards/pozombie", ct);
        boardResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var board = await boardResp.Content.ReadFromJsonAsync<JsonObject>(ct);
        board!["gameKey"]!.GetValue<string>().Should().Be("pozombie");
        board["title"]!.GetValue<string>().Should().Be("PoZombie");
        board["unit"]!.GetValue<string>().Should().Be("Score");
    }
}

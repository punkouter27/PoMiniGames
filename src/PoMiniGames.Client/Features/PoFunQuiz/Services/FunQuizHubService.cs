using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;
using Microsoft.Extensions.Configuration;

namespace PoMiniGames.Client.Features.PoFunQuiz.Services;

// ── Wire-format records (mirror server contracts) ──────────────────────────

public record FunQuizPlayerStateDto(string Name, int Score, int Streak);

public record FunQuizGameStateDto(
    string GameId,
    string HostName,
    string State,
    List<FunQuizPlayerStateDto> Players,
    List<FunQuizQuestionDto> Questions,
    int CurrentQuestionIndex,
    string Category,
    int SecondsPerQuestion);

public record FunQuizQuestionDto(
    string Text,
    List<string> Options,
    int CorrectOptionIndex,
    string Category,
    int BasePoints);

public record FunQuizScoreUpdateDto(string GameId, string PlayerName, int TotalScore, int Streak, int MaxStreak);

public record FunQuizPlayerFinishedQuestionDto(string GameId, string PlayerName, int FinishedCount, int TotalPlayers);

public record FunQuizGameFinishedDto(string GameId, IReadOnlyDictionary<string, int> FinalScores, FunQuizPlayerStateDto? Winner, bool IsTie);

/// <summary>
/// Client-side wrapper over <c>/funquiz/gamehub</c>. Two-player SignalR trivia:
/// JoinMatch → UpdateScore loop → PlayerFinished → GameFinished.
/// </summary>
/// <remarks>
/// The lobby is its own hub (<c>/funquiz/lobby-hub</c>, driven by <c>OnlineLobby</c>); when its
/// host starts, both players get the match's internal code and claim their seats with
/// <see cref="JoinMatch"/>. The server then tracks which game you are in by connection, so nothing
/// downstream needs a game id. <c>GameId</c> stays on the payload records purely as the server's
/// correlation value — the UI does not show it and never sends it back.
/// </remarks>
public sealed class FunQuizHubService : GameHubClient
{
    private readonly IConfiguration _configuration;

    public event Action<FunQuizGameStateDto>? OnGameUpdated;
    public event Action<FunQuizGameStateDto>? OnGameStarted;
    public event Action<FunQuizScoreUpdateDto>? OnScoreUpdated;
    public event Action<FunQuizPlayerFinishedQuestionDto>? OnPlayerFinishedQuestion;
    public event Action<FunQuizGameFinishedDto>? OnGameFinished;

    // Connection lifecycle events (consumed by the page to render a
    // "Reconnecting…" banner so players know the lobby is healing, not dead).
    public event Action<Exception?>? OnReconnecting;
    public event Action<string?>? OnReconnected;
    public event Action<Exception?>? OnClosed;

    public bool IsReconnecting { get; private set; }

    // Dev-box quirk: on this dev machine the WebSocket upgrade
    // through `UseResponseCompression` takes 30-60s to complete (one full
    // reload cycle per handshake), which makes 2-player testing brittle —
    // the host's connection can drop before the second player finishes
    // negotiating and the lobby state goes stale. Setting
    // `PoMiniGames:FunQuiz:ForceSkipWebSockets=true` in appsettings restricts
    // the client to ServerSentEvents / LongPolling, which establish in <1s
    // and are functionally identical for our bidirectional invoke + push
    // pattern. Production should keep the default (WS preferred).
    // Trim-safe config read: IConfiguration.GetValue<T> is annotated
    // RequiresUnreferencedCode, so a direct index lookup + TryParse avoids the
    // warning under PublishTrimmed=true.
    protected override HttpTransportType? Transports =>
        bool.TryParse(_configuration["PoMiniGames:FunQuiz:ForceSkipWebSockets"], out var skip) && skip
            ? HttpTransportType.ServerSentEvents | HttpTransportType.LongPolling
            : null;

    protected override TimeSpan[] ReconnectDelays =>
        [TimeSpan.FromSeconds(0), TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(5)];

    public FunQuizHubService(IConfiguration configuration, ApiEndpoints endpoints) : base(endpoints, "funquiz/gamehub")
    {
        _configuration = configuration;
    }

    public Task ConnectAsync() => ConnectHubAsync();

    protected override void RegisterHandlers(HubConnection hub)
    {
        hub.On<FunQuizGameStateDto>("GameUpdated", p => OnGameUpdated?.Invoke(p));
        hub.On<FunQuizGameStateDto>("GameStarted", p => OnGameStarted?.Invoke(p));
        hub.On<FunQuizScoreUpdateDto>("ScoreUpdated", p => OnScoreUpdated?.Invoke(p));
        hub.On<FunQuizPlayerFinishedQuestionDto>("PlayerFinishedQuestion", p => OnPlayerFinishedQuestion?.Invoke(p));
        hub.On<FunQuizGameFinishedDto>("GameFinished", p => OnGameFinished?.Invoke(p));
    }

    protected override async Task OnReconnectingAsync(Exception? error)
    {
        await base.OnReconnectingAsync(error);
        OnReconnecting?.Invoke(error);
    }

    protected override async Task OnReconnectedAsync(string? connectionId)
    {
        await base.OnReconnectedAsync(connectionId);
        OnReconnected?.Invoke(connectionId);
    }

    protected override async Task OnClosedAsync(Exception? error)
    {
        await base.OnClosedAsync(error);
        OnClosed?.Invoke(error);
    }

    /// <summary>Claim the seat the lobby reserved for <paramref name="playerName"/>, by the internal match code.</summary>
    public Task JoinMatch(string matchCode, string playerName)
    {
        EnsureConnected();
        return Hub!.InvokeAsync("JoinMatch", matchCode, playerName);
    }

    public Task UpdateScore(bool isCorrect, double speedMultiplier, int secondsRemaining)
    {
        EnsureConnected();
        return Hub!.InvokeAsync("UpdateScore", isCorrect, speedMultiplier, secondsRemaining);
    }

    public Task PlayerFinished()
    {
        EnsureConnected();
        return Hub!.InvokeAsync("PlayerFinished");
    }

    public Task AdvanceQuestion()
    {
        EnsureConnected();
        return Hub!.InvokeAsync("AdvanceQuestion");
    }

    private void EnsureConnected()
    {
        if (!IsConnected)
        {
            throw new InvalidOperationException("Hub connection is not active. Call ConnectAsync first.");
        }
    }
}

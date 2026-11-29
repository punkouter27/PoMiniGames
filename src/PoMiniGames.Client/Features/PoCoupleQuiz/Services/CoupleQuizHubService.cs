using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.SignalR.Client;
using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;
using PoMiniGames.Shared;

namespace PoMiniGames.Client.Features.PoCoupleQuiz.Services;

/// <summary>
/// Strongly-typed mirror of the PoCoupleQuiz server contracts. Lives in the client
/// project so the WASM doesn't depend on the host's types. Field shapes match the
/// server payloads exactly (camelCase via JSON).
/// </summary>
/// <remarks>
/// The payloads carry no game code: the lobby (its own hub, see <c>OnlineLobby</c>) pairs the
/// players and hands both an internal match code, which <see cref="JoinMatchAsync"/> claims a seat with.
/// </remarks>
public record CoupleQuizGamePlayerState(string Name, bool IsKingPlayer, int Score);

public record CoupleQuizGameStartedPayload(
    string KingPlayerName,
    List<CoupleQuizGamePlayerState> Players,
    string QuestionText,
    string QuestionCategory,
    int RoundIndex,
    int MaxRounds,
    int RoundSeconds);

public record CoupleQuizRoundStartedPayload(
    int RoundIndex,
    int MaxRounds,
    string KingPlayerName,
    List<CoupleQuizGamePlayerState> Players,
    string QuestionText,
    string QuestionCategory,
    int RoundSeconds);

public record CoupleQuizAnswerRecordedPayload(string PlayerName, int RoundIndex);

public record CoupleQuizRoundResultPayload(
    int RoundIndex,
    string KingAnswer,
    List<string> MatchedPlayers,
    Dictionary<string, int> Scores,
    Dictionary<string, string> PlayerAnswers,
    List<CoupleQuizGamePlayerState> Players);

public record CoupleQuizGameOverPayload(
    IReadOnlyDictionary<string, int> FinalScores,
    List<CoupleQuizGamePlayerState> Players);

/// <summary>The lobby hand-off to the game page: the internal match code and this player seat name.</summary>
public sealed record CoupleQuizPendingMatch(string MatchCode, string PlayerName);

/// <summary>
/// Client-side wrapper around the <c>/hubs/couplequiz/game</c> SignalR connection.
/// Exposes the server events as C# events for the page to subscribe to. The page
/// should call <see cref="ConnectAsync"/> on init, then <see cref="JoinMatchAsync"/>
/// with the code the lobby handed over (<see cref="PendingMatch"/>).
/// </summary>
public sealed class CoupleQuizHubService : GameHubClient
{

    /// <summary>The match the lobby reserved, waiting for the game page to claim its seat.</summary>
    public CoupleQuizPendingMatch? PendingMatch { get; set; }

    /// <summary>Take (and clear) the pending match, so a refresh of the game page cannot rejoin a stale one.</summary>
    public CoupleQuizPendingMatch? TakePendingMatch()
    {
        var pending = PendingMatch;
        PendingMatch = null;
        return pending;
    }

    public event Action<CoupleQuizGameStartedPayload>? OnGameStarted;
    public event Action<CoupleQuizRoundStartedPayload>? OnRoundStarted;
    public event Action<CoupleQuizAnswerRecordedPayload>? OnAnswerRecorded;
    public event Action<CoupleQuizRoundResultPayload>? OnRoundResult;
    public event Action<CoupleQuizGameOverPayload>? OnGameOver;
    public event Action<string>? OnGameError;

    // Absolute hub URL (ApiEndpoints.Hub): SignalR ignores the DI HttpClient BaseAddress, so the path
    // is composed against the API host, not the WASM host (a 405 on /negotiate otherwise).
    public CoupleQuizHubService(ApiEndpoints endpoints) : base(endpoints, HubPaths.CoupleQuizGame) { }

    public Task ConnectAsync() => ConnectHubAsync();

    // No re-join on reconnect: the server dropped the seat with the old connection, and a match cannot resume.
    protected override void RegisterHandlers(HubConnection hub)
    {
        hub.On<CoupleQuizGameStartedPayload>("GameStarted", p => OnGameStarted?.Invoke(p));
        hub.On<CoupleQuizRoundStartedPayload>("RoundStarted", p => OnRoundStarted?.Invoke(p));
        hub.On<CoupleQuizAnswerRecordedPayload>("AnswerRecorded", p => OnAnswerRecorded?.Invoke(p));
        hub.On<CoupleQuizRoundResultPayload>("RoundResult", p => OnRoundResult?.Invoke(p));
        hub.On<CoupleQuizGameOverPayload>("GameOver", p => OnGameOver?.Invoke(p));
        hub.On<string>("GameError", m => OnGameError?.Invoke(m));
    }

    /// <summary>Claim the seat the lobby reserved, by the internal match code.</summary>
    public Task JoinMatchAsync(string matchCode, string playerName)
    {
        EnsureConnected();
        return Hub!.InvokeAsync("JoinMatch", matchCode, playerName);
    }

    public Task SubmitAnswerAsync(string answer)
    {
        EnsureConnected();
        return Hub!.InvokeAsync("SubmitAnswer", answer);
    }

    private void EnsureConnected()
    {
        if (!IsConnected)
        {
            throw new InvalidOperationException("Hub connection is not active. Call ConnectAsync first.");
        }
    }
}

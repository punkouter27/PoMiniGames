using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.SignalR.Protocol;
using PoMiniGames.Client.Services.Http;

namespace PoMiniGames.Client.Services.Play;

/// <summary>
/// The connect / reconnect / dispose lifecycle every in-game hub wrapper shares (the lobby and
/// turn-match wrappers have their own: <see cref="LobbyClient{TPlayer}"/>, <see cref="TurnMatchClient"/>).
/// It builds the connection through <see cref="HubConnectionFactory"/> (credentials handler,
/// automatic reconnect, the SignalR keep-alive and server-timeout defaults), lets the game
/// register its events in <see cref="RegisterHandlers"/>, reports transport changes through
/// <see cref="ConnectionChanged"/>, and tears everything down on dispose. A game overrides the
/// <c>OnReconnecting/OnReconnected/OnClosed</c> hooks to rejoin or to give up.
/// </summary>
public abstract class GameHubClient : IAsyncDisposable
{
    private readonly ApiEndpoints _endpoints;
    private readonly string _hubPath;
    private readonly List<IDisposable> _subs = [];

    /// <param name="hubPath">Hub path relative to the API base, e.g. <c>hubs/pobrawl/match</c>.</param>
    protected GameHubClient(ApiEndpoints endpoints, string hubPath)
    {
        _endpoints = endpoints;
        _hubPath = hubPath;
    }

    /// <summary>Transport-level changes a page may surface (reconnecting, closed).</summary>
    public event Action<HubConnectionState>? ConnectionChanged;

    protected HubConnection? Hub { get; private set; }

    public HubConnectionState ConnectionState => Hub?.State ?? HubConnectionState.Disconnected;

    protected bool IsConnected => Hub is { State: HubConnectionState.Connected };

    /// <summary>Optional game-specific inbound protocol fast path (see <see cref="HubConnectionFactory.Create"/>).</summary>
    protected virtual Func<IHubProtocol, IHubProtocol>? ProtocolDecorator => null;

    /// <summary>Optional transport restriction (null keeps SignalR's default negotiation).</summary>
    protected virtual HttpTransportType? Transports => null;

    /// <summary>Optional reconnect backoff (null keeps SignalR's default 0/2/10/30 s schedule).</summary>
    protected virtual TimeSpan[]? ReconnectDelays => null;

    /// <summary>Subscribe the game's server events on the freshly built connection (use <see cref="On{T}"/> helpers or <c>hub.On</c> directly).</summary>
    protected abstract void RegisterHandlers(HubConnection hub);

    protected virtual Task OnReconnectingAsync(Exception? error)
    {
        RaiseConnectionChanged(HubConnectionState.Reconnecting);
        return Task.CompletedTask;
    }

    protected virtual Task OnReconnectedAsync(string? connectionId)
    {
        RaiseConnectionChanged(HubConnectionState.Connected);
        return Task.CompletedTask;
    }

    protected virtual Task OnClosedAsync(Exception? error)
    {
        RaiseConnectionChanged(HubConnectionState.Disconnected);
        return Task.CompletedTask;
    }

    /// <summary>Runs first on dispose, with the live connection (or null), for a farewell call or loop cancellation.</summary>
    protected virtual ValueTask OnDisposingAsync(HubConnection? hub) => ValueTask.CompletedTask;

    protected void RaiseConnectionChanged(HubConnectionState state) => ConnectionChanged?.Invoke(state);

    /// <summary>Remember a subscription so dispose and <see cref="CloseHubAsync"/> release it.</summary>
    protected void Track(IDisposable subscription) => _subs.Add(subscription);

    /// <summary>Build the connection on first use, then start it if it is not running. Safe to call again.</summary>
    protected async Task ConnectHubAsync(CancellationToken ct = default)
    {
        if (Hub is null)
        {
            var hub = HubConnectionFactory.Create(_endpoints.Hub(_hubPath), Transports, ReconnectDelays, ProtocolDecorator);
            RegisterHandlers(hub);
            hub.Reconnecting += OnReconnectingAsync;
            hub.Reconnected += OnReconnectedAsync;
            hub.Closed += OnClosedAsync;
            Hub = hub;
        }
        if (Hub.State != HubConnectionState.Disconnected) return;
        await Hub.StartAsync(ct);
        RaiseConnectionChanged(Hub.State);
    }

    protected HubConnection Require() =>
        Hub ?? throw new InvalidOperationException("ConnectAsync has not been called.");

    /// <summary>Fire-and-forget send that swallows a dead link (the reconnect or close path reports it).</summary>
    protected async Task SendQuietlyAsync(string method, params object?[] args)
    {
        var hub = Hub;
        if (hub is not { State: HubConnectionState.Connected }) return;
        try { await hub.SendCoreAsync(method, args); } catch { /* the reconnect / close path reports a dead link */ }
    }

    /// <summary>Drop the connection and its subscriptions now; a later <see cref="ConnectHubAsync"/> builds a fresh one.</summary>
    protected async Task CloseHubAsync()
    {
        var hub = Hub;
        Hub = null;
        foreach (var s in _subs) s.Dispose();
        _subs.Clear();
        if (hub is not null)
        {
            try { await hub.DisposeAsync(); } catch { /* socket may already be closed */ }
        }
    }

    public async ValueTask DisposeAsync()
    {
        var hub = Hub;
        await OnDisposingAsync(hub);
        await CloseHubAsync();
        GC.SuppressFinalize(this);
    }
}

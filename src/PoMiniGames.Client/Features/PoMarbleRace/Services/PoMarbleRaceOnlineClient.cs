using Microsoft.AspNetCore.SignalR.Client;
using PoMiniGames.Shared.Games;
using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Shared;

namespace PoMiniGames.Client.Features.PoMarbleRace.Services;

/// <summary>
/// Client-side wrapper around <c>/hubs/pomarblerace/race</c>. Owned by the page for the life
/// of the online session. Host pages push frames and events through it; guest pages
/// receive them and push steering. Frames are fire-and-forget with a one-deep send
/// queue: a slow link drops frames rather than queueing a backlog the guest would then
/// replay late.
/// </summary>
public sealed class PoMarbleRaceOnlineClient : GameHubClient
{
    private Task _frameInFlight = Task.CompletedTask;

    public PoMarbleRaceOnlineClient(ApiEndpoints endpoints) : base(endpoints, HubPaths.PoMarbleRaceRace) { }

    public event Action<MarbleRaceStart>? RaceStarted;
    public event Action<MarbleRaceFrame>? FrameReceived;
    public event Action<MarbleRacePhase>? PhaseReceived;
    public event Action<MarbleRacePodium>? PodiumReceived;
    public event Action<MarbleRaceResult>? ResultReceived;
    public event Action<int>? GuestSteerReceived;
    public event Action? GuestSpinBurstReceived;
    public event Action? PeerLeft;
    public Task ConnectAsync() => ConnectHubAsync();

    protected override void RegisterHandlers(HubConnection hub)
    {
        hub.On<MarbleRaceStart>("raceStarted", s => RaceStarted?.Invoke(s));
        hub.On<MarbleRaceFrame>("frame", f => FrameReceived?.Invoke(f));
        hub.On<MarbleRacePhase>("phase", p => PhaseReceived?.Invoke(p));
        hub.On<MarbleRacePodium>("podium", p => PodiumReceived?.Invoke(p));
        hub.On<MarbleRaceResult>("result", r => ResultReceived?.Invoke(r));
        hub.On<int>("guestSteer", d => GuestSteerReceived?.Invoke(d));
        hub.On("guestSpinBurst", () => GuestSpinBurstReceived?.Invoke());
        hub.On("peerLeft", () => PeerLeft?.Invoke());
    }

    // A reconnect gets a new connection id the server has already forgotten, and the
    // peer has already been told we left — the race cannot resume. Surface it as gone.
    protected override Task OnReconnectedAsync(string? connectionId)
    {
        PeerLeft?.Invoke();
        return Task.CompletedTask;
    }

    /// <summary>
    /// Take this player's seat in the match the lobby started, by the internal code its
    /// <c>gameStarted</c> carried. <c>raceStarted</c> follows once both seats are in. False when
    /// the match is gone (the other player never arrived).
    /// </summary>
    public Task<bool> JoinMatchAsync(string matchCode) =>
        Require().InvokeAsync<bool>("JoinMatch", matchCode);

    /// <summary>Host: push a frame unless the previous one is still on the wire.</summary>
    public void SendFrame(MarbleRaceFrame frame)
    {
        if (!IsConnected) return;
        if (!_frameInFlight.IsCompleted) return;
        _frameInFlight = SendQuietlyAsync("HostFrame", frame);
    }

    public Task SendPhaseAsync(MarbleRacePhase phase) => SendQuietlyAsync("HostPhase", phase);
    public Task SendPodiumAsync(MarbleRacePodium podium) => SendQuietlyAsync("HostPodium", podium);
    public Task SendResultAsync(MarbleRaceResult result) => SendQuietlyAsync("HostResult", result);

    /// <summary>Guest: steering direction, -1/0/+1.</summary>
    public Task SteerAsync(int dir) => SendQuietlyAsync("Steer", dir);

    /// <summary>Guest: trigger grounded English spin-burst on the host.</summary>
    public Task SpinBurstAsync() => SendQuietlyAsync("SpinBurst");

    public async Task LeaveAsync()
    {
        if (Hub is not { State: HubConnectionState.Connected } hub) return;
        try { await hub.InvokeAsync("Leave"); } catch { /* leaving anyway */ }
    }
}

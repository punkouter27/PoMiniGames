using Microsoft.AspNetCore.SignalR.Client;
using PoMiniGames.Shared.Games;
using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Shared;

namespace PoMiniGames.Client.Features.PoVoxelStrike.Services;

/// <summary>
/// Client-side wrapper around the PoVoxelStrike lockstep hub (<c>/hubs/povoxelstrike/lockstep</c>):
/// active run; relays inputs from the local player to the server, surfaces incoming frames from
/// peers, and forwards heartbeats so the server can flag desync. The ready/start lobby is the
/// shared <c>OnlineLobby</c> on the page, not part of this client.
/// </summary>
/// <remarks>
/// The lockstep runtime uses a strict ordering contract: every client observes every input
/// batch in PlayerNumber order, then applies them locally. There is no authoritative sim — the
/// server only relays inputs. Determinism is the client's responsibility; the server-side
/// validation is "did your fingerprint match the aggregate the server stamped on this frame?".
/// </remarks>
public sealed class PoVoxelStrikeMultiplayerClient : GameHubClient
{
    /// <summary>The game code this connection is bound to; surfaced for the lockstep reconnect handler.</summary>
    private string _gameCode = "";

    /// <summary>One tick of authoritative state; the engine applies each batch in order.</summary>
    public event Action<PoVoxelStrikeLockstepFrame>? FrameReceived;
    /// <summary>A peer dropped; payload is the connection id (informational only).</summary>
    public event Action<string>? PlayerDropped;
    /// <summary>The host ended the run; payload is empty.</summary>
    public event Action? RunEnded;
    /// <summary>A squadmate carved the arena: (playerNumber, kind, structure index, x, y, z).</summary>
    public event Action<int, int, int, float, float, float>? CarveReceived;
    /// <summary>A squadmate took the chalice; payload is their player number.</summary>
    public event Action<int>? SquadWon;

    public PoVoxelStrikeMultiplayerClient(ApiEndpoints endpoints) : base(endpoints, HubPaths.PoVoxelStrikeLockstep) { }

    // ── Lockstep ──────────────────────────────────────────────────────────

    /// <summary>
    /// Join (or rejoin) the active run. Returns the session info (players, tick rate) so
    /// the engine can spin up its multiplayer branch with the correct player roster.
    /// </summary>
    public async Task<PoVoxelStrikeLockstepSessionInfo?> JoinLockstepAsync(string gameCode)
    {
        _gameCode = gameCode;
        await ConnectHubAsync();
        return await Require().InvokeAsync<PoVoxelStrikeLockstepSessionInfo?>("JoinLockstep", _gameCode);
    }

    protected override void RegisterHandlers(HubConnection hub)
    {
        Track(hub.On<PoVoxelStrikeLockstepFrame>("frame", f => FrameReceived?.Invoke(f)));
        Track(hub.On<string>("playerDropped", c => PlayerDropped?.Invoke(c)));
        Track(hub.On("runEnded", () => RunEnded?.Invoke()));
        Track(hub.On<int, int, int, float, float, float>("carve",
            (n, kind, structure, x, y, z) => CarveReceived?.Invoke(n, kind, structure, x, y, z)));
        Track(hub.On<int>("squadWon", n => SquadWon?.Invoke(n)));
    }

    protected override async Task OnReconnectedAsync(string? connectionId)
    {
        await base.OnReconnectedAsync(connectionId);
        try { await Require().InvokeAsync<PoVoxelStrikeLockstepSessionInfo?>("JoinLockstep", _gameCode); }
        catch { /* surfaced on next user action */ }
    }

    /// <summary>Ship a batch of local inputs to the server for relay on the next frame.</summary>
    public Task SubmitInputsAsync(PoVoxelStrikeInputBatch batch)
    {
        // Stamp the connection id client-side; the hub overwrites it server-side too.
        batch.ConnectionId = Hub?.ConnectionId ?? "";
        return Hub?.InvokeAsync("SubmitInputs", batch) ?? Task.CompletedTask;
    }

    /// <summary>Tell the server the last tick we acked + the local fingerprint for desync detection.</summary>
    public Task HeartbeatAsync(PoVoxelStrikeClientHeartbeat heartbeat)
        => Hub?.InvokeAsync("Heartbeat", heartbeat) ?? Task.CompletedTask;

    /// <summary>Relay one carve to the squad. Sent, not invoked: nothing waits on a reply, and
    /// a hole must never queue behind the previous one's acknowledgement.</summary>
    public Task SendCarveAsync(int playerNumber, int kind, int structure, float x, float y, float z) =>
        Hub?.SendAsync("Carve", playerNumber, kind, structure, x, y, z) ?? Task.CompletedTask;

    /// <summary>Tell the squad the chalice is taken.</summary>
    public Task ClaimChaliceAsync(int playerNumber) =>
        Hub?.SendAsync("ClaimChalice", playerNumber) ?? Task.CompletedTask;

    /// <summary>Host-only: end the run and broadcast runEnded to every peer.</summary>
    public Task EndRunAsync() => Hub?.InvokeAsync("EndRun") ?? Task.CompletedTask;

    /// <summary>Close the lockstep connection when the run ends.</summary>
    public Task StopLockstepAsync()
    {
        _gameCode = "";
        return CloseHubAsync();
    }
}

using Microsoft.AspNetCore.SignalR;
using PoMiniGames.Features.Shared;
using PoMiniGames.Shared.Games;

namespace PoMiniGames.Features.PoRacer;

public sealed class PoRacerRaceHub(PoRacerRaceRegistry registry) : GameSessionHub
{
    protected override Task OnConnectionDroppedAsync()
    {
        registry.RemoveConnection(Context.ConnectionId);
        return Task.CompletedTask;
    }

    public async Task<PoRacerRaceSnapshot> JoinRace(string code, bool asPlayer = false, string? trackId = null, PoRacerJoinOptions? options = null)
    {
        var identity = RequireIdentity();
        var player = new PoRacerLobbyPlayer(Context.ConnectionId, identity.DisplayName, identity.IsGuest, true, identity.UserId);
        var race = registry.Join(code, asPlayer, player, trackId, options);
        int? localCarId = null;
        var repainted = false;
        if (asPlayer)
        {
            localCarId = race.BindPlayer(Context.ConnectionId, identity.UserId);
            if (localCarId is null) throw new HubException("You do not have a seat in this race. Return to the lobby.");
            repainted = race.SetPaint(identity.UserId, options?.ColorHex, options?.Livery);
        }
        var oldCode = registry.CodeFor(Context.ConnectionId);
        if (oldCode is not null && !string.Equals(oldCode, race.GameCode, StringComparison.OrdinalIgnoreCase))
            await LeaveGroupAsync(PoRacerRaceRegistry.RaceGroup(oldCode));
        registry.RegisterConnection(race.GameCode, Context.ConnectionId);
        await JoinGroupAsync(PoRacerRaceRegistry.RaceGroup(race.GameCode));
        var snapshot = race.Snapshot();
        snapshot.Static = race.GetStaticWorld();
        snapshot.LocalCarId = localCarId;
        snapshot.Result = race.Result;
        // The drivers already racing got their roster before this car had its paint.
        if (repainted)
            await Clients.OthersInGroup(PoRacerRaceRegistry.RaceGroup(race.GameCode)).SendAsync("raceRoster", snapshot.Static.Roster);
        return snapshot;
    }

    public Task SendInput(PoRacerInput input)
    {
        var code = registry.CodeFor(Context.ConnectionId);
        if (code is not null) registry.GetByCode(code)?.SetInput(Context.ConnectionId, input);
        return Task.CompletedTask;
    }

    /// <summary>Pause or resume a solo race. A shared race has no pause: one driver cannot stop the clock for the rest.</summary>
    public Task SetPaused(bool paused)
    {
        var code = registry.CodeFor(Context.ConnectionId);
        if (code is not null && code.StartsWith("solo-", StringComparison.OrdinalIgnoreCase))
            registry.GetByCode(code)?.SetPaused(Context.ConnectionId, paused);
        return Task.CompletedTask;
    }
}

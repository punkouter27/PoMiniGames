using Microsoft.AspNetCore.SignalR;
using PoMiniGames.Features.Identity;

namespace PoMiniGames.Features.Shared;

/// <summary>
/// The plumbing every in-game hub (a race, a match relay, a lockstep run) repeats: refuse a
/// connection with no player id, join and leave the per-game group, and run the game's own
/// cleanup when the socket drops. Lobbies use <c>LobbyHub</c> and turn games <c>TurnMatchHub</c>;
/// this is for the hubs whose lifecycle is their own.
/// </summary>
public abstract class GameSessionHub : Hub
{
    /// <summary>The caller's identity; throws a <see cref="HubException"/> the client can toast when the connection carried no player id.</summary>
    protected RequestIdentity.Identity RequireIdentity()
    {
        var identity = RequestIdentity.Resolve(Context.User);
        if (string.IsNullOrEmpty(identity.UserId))
            throw new HubException("This connection carried no player id. Reload the page and try again.");
        return identity;
    }

    protected Task JoinGroupAsync(string group) => Groups.AddToGroupAsync(Context.ConnectionId, group);

    protected Task LeaveGroupAsync(string group) => Groups.RemoveFromGroupAsync(Context.ConnectionId, group);

    /// <summary>The game's cleanup when this connection goes away (SignalR drops group membership itself).</summary>
    protected abstract Task OnConnectionDroppedAsync();

    public sealed override async Task OnDisconnectedAsync(Exception? exception)
    {
        await OnConnectionDroppedAsync();
        await base.OnDisconnectedAsync(exception);
    }
}

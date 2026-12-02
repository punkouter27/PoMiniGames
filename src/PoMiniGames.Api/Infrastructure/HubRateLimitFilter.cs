using System.Collections.Concurrent;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.SignalR;

namespace PoMiniGames.Infrastructure;

/// <summary>
/// Per-connection invocation ceiling shared across all 18 SignalR hubs.
/// High enough (180 invocations/sec) that 60 Hz real-time game streams never trip it,
/// while preventing a single runaway or malicious socket from saturating server CPU.
/// </summary>
internal sealed class HubRateLimitFilter : IHubFilter
{
    private const int PermitsPerSecond = 180;
    private readonly ConcurrentDictionary<string, FixedWindowRateLimiter> _limiters = new(StringComparer.Ordinal);

    public async ValueTask<object?> InvokeMethodAsync(
        HubInvocationContext invocationContext,
        Func<HubInvocationContext, ValueTask<object?>> next)
    {
        var limiter = _limiters.GetOrAdd(
            invocationContext.Context.ConnectionId,
            static _ => new FixedWindowRateLimiter(new FixedWindowRateLimiterOptions
            {
                PermitLimit = PermitsPerSecond,
                Window = TimeSpan.FromSeconds(1),
                AutoReplenishment = true,
                QueueLimit = 0,
            }));

        using var lease = limiter.AttemptAcquire();
        if (!lease.IsAcquired)
        {
            throw new HubException("Rate limit exceeded. Slow down and retry.");
        }

        return await next(invocationContext);
    }

    public Task OnDisconnectedAsync(
        HubLifetimeContext context,
        Exception? exception,
        Func<HubLifetimeContext, Exception?, Task> next)
    {
        if (_limiters.TryRemove(context.Context.ConnectionId, out var limiter))
        {
            limiter.Dispose();
        }

        return next(context, exception);
    }
}

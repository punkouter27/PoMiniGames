using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Primitives;

namespace PoMiniGames.Features.Leaderboard;

/// <summary>
/// Short-lived in-memory cache for unified leaderboard reads so every <c>GET /api/leaderboards</c>
/// does not fan out 23+ Azure Table Storage partition scans on the F1 plan. Any score write calls
/// <see cref="Invalidate"/> to expire cached boards immediately.
/// </summary>
public sealed class LeaderboardCache : IDisposable
{
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromSeconds(20);
    private readonly IMemoryCache _cache;
    private readonly object _gate = new();
    private CancellationTokenSource _resetToken = new();

    public LeaderboardCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    public Task<T> GetOrCreateAsync<T>(string key, Func<Task<T>> factory)
    {
        var cacheKey = "lb:" + key;
        return _cache.GetOrCreateAsync(cacheKey, entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = DefaultTtl;
            entry.AddExpirationToken(GetExpirationToken());
            return factory();
        })!;
    }

    /// <summary>Evicts all cached leaderboard snapshots immediately after a write.</summary>
    public void Invalidate()
    {
        CancellationTokenSource previous;
        lock (_gate)
        {
            previous = _resetToken;
            _resetToken = new CancellationTokenSource();
        }

        try
        {
            previous.Cancel();
        }
        finally
        {
            previous.Dispose();
        }
    }

    private IChangeToken GetExpirationToken()
    {
        lock (_gate)
        {
            return new CancellationChangeToken(_resetToken.Token);
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _resetToken.Dispose();
        }
    }
}

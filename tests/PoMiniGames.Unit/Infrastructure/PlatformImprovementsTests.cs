using FluentAssertions;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using PoMiniGames.Domain.Primitives;
using PoMiniGames.Features.Integrity;
using PoMiniGames.Features.Leaderboard;
using PoMiniGames.Infrastructure;

namespace PoMiniGames.Unit.Infrastructure;

public sealed class PlatformImprovementsTests
{
    [Fact]
    public void BoundedTtlCache_ExpiresEntriesAndEnforcesCapacity()
    {
        var clock = new FakeTimeProvider(DateTimeOffset.UtcNow);
        var cache = new BoundedTtlCache<string, int>(maxEntries: 4, ttl: TimeSpan.FromMinutes(5), StringComparer.Ordinal, clock);

        cache.Set("a", 1);
        cache.TryGet("a", out var hit).Should().BeTrue();
        hit.Should().Be(1);

        clock.Advance(TimeSpan.FromMinutes(6));
        cache.TryGet("a", out _).Should().BeFalse("expired entries must not be returned");

        for (var i = 0; i < 10; i++)
        {
            clock.Advance(TimeSpan.FromSeconds(1));
            cache.Set($"k{i}", i);
        }

        cache.Count.Should().BeLessThanOrEqualTo(4, "cache must shed oldest entries when exceeding maxEntries");
        cache.TryGet("k9", out var latest).Should().BeTrue();
        latest.Should().Be(9);
    }

    [Fact]
    public async Task LeaderboardCache_CachesReadsAndEvictsOnInvalidate()
    {
        using var mem = new MemoryCache(new MemoryCacheOptions());
        using var cache = new LeaderboardCache(mem);

        var calls = 0;
        var first = await cache.GetOrCreateAsync("all:false:5", () => Task.FromResult(++calls));
        var second = await cache.GetOrCreateAsync("all:false:5", () => Task.FromResult(++calls));
        first.Should().Be(1);
        second.Should().Be(1);

        cache.Invalidate();

        var afterInvalidate = await cache.GetOrCreateAsync("all:false:5", () => Task.FromResult(++calls));
        afterInvalidate.Should().Be(2);
    }

    [Fact]
    public void PlaySessionService_AllowsExpiredSignedTokenOnlyForOfflineReplayWithinGrace()
    {
        var clock = new FakeTimeProvider(new DateTimeOffset(2026, 12, 17, 12, 0, 0, TimeSpan.Zero));
        var dp = new EphemeralDataProtectionProvider();
        var options = new StaticMonitor<IntegrityOptions>(new IntegrityOptions
        {
            Mode = IntegrityMode.Enforce,
            SessionTtlMinutes = 60,
            OfflineGraceHours = 24,
            MaxCreditedSeconds = 900,
        });
        var svc = new PlaySessionService(dp, options, clock);
        var ticket = svc.Issue(GameKey.PoMarbleRace, "player-1");

        // Advance past live TTL (60m) but inside 24h offline grace.
        clock.Advance(TimeSpan.FromHours(3));

        var live = svc.Redeem(ticket.Token, GameKey.PoMarbleRace, "player-1", isOfflineReplay: false);
        live.Status.Should().Be(PlaySessionStatus.Expired);

        var offline = svc.Redeem(ticket.Token, GameKey.PoMarbleRace, "player-1", isOfflineReplay: true);
        offline.Status.Should().Be(PlaySessionStatus.Valid);
        offline.Elapsed.Should().Be(TimeSpan.FromSeconds(900));

        // Past TTL + OfflineGrace: rejected even for offline replay.
        clock.Advance(TimeSpan.FromHours(23));
        var tooOld = svc.Redeem(ticket.Token, GameKey.PoMarbleRace, "player-1", isOfflineReplay: true);
        tooOld.Status.Should().Be(PlaySessionStatus.Expired);
    }

    private sealed class StaticMonitor<T>(T value) : IOptionsMonitor<T>
    {
        public T CurrentValue => value;
        public T Get(string? name) => value;
        public IDisposable? OnChange(Action<T, string?> listener) => null;
    }
}

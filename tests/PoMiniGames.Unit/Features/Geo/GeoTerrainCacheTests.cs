using FluentAssertions;
using PoMiniGames.Features.Geo;
using Xunit;

namespace PoMiniGames.Unit.Features.Geo;

public sealed class GeoTerrainCacheTests
{
    [Fact]
    public void Remember_NeverHoldsMoreThanTheCap_WhenCallersSweepCoordinates()
    {
        var now = DateTimeOffset.UtcNow;
        for (var i = 0; i < GeoTerrainEndpoints.MaxCacheEntries + 50; i++)
            GeoTerrainEndpoints.Remember($"sweep-{i}", now, [0]);

        GeoTerrainEndpoints.CachedCount.Should().BeLessThanOrEqualTo(GeoTerrainEndpoints.MaxCacheEntries,
            "the key is caller-chosen, so the cache must not grow without bound on the F1 plan");
    }
}

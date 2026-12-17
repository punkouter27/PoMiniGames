using Microsoft.Playwright;

namespace PoMiniGames.E2EUI;

/// <summary>
/// Smoke coverage for newly audited routes: Home hub (live lobby status fetch),
/// PoCapitol Courtyard map, PoBrawl 1P, and PoFighter 1P.
/// </summary>
[Collection(KestrelServerCollection.Name)]
public sealed class CourtyardAndBrawlSmokeTests(KestrelServerFixture fixture)
{
    private static readonly ViewportSize Desktop = new() { Width = 1280, Height = 720 };

    [UiTheory]
    [InlineData("/")]
    [InlineData("/pocapitol/1player?map=courtyard")]
    [InlineData("/pobrawl/1player")]
    [InlineData("/pofighter/1player")]
    public async Task Route_LoadsWithoutUnhandledPageErrors(string route)
    {
        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync(BrowserLaunch.Options());
        var context = await browser.NewPlayerContextAsync(new BrowserNewContextOptions { ViewportSize = Desktop });
        var page = await context.NewPageAsync();
        await using var guard = PlaywrightErrorGuard.Watch(page);

        var response = await page.GotoAsync($"{fixture.ServerAddress.TrimEnd('/')}{route}", new PageGotoOptions
        {
            WaitUntil = WaitUntilState.NetworkIdle,
            Timeout = 45_000,
        });

        response.Should().NotBeNull();
        response!.Ok.Should().BeTrue($"route {route} should return 2xx");
    }
}

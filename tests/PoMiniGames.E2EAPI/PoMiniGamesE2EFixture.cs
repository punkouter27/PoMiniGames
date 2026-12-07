using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;

namespace PoMiniGames.E2EAPI;

/// <summary>
/// Spins the real host in-process via <see cref="WebApplicationFactory{TEntryPoint}"/>
/// so the e2e tests exercise the full ASP.NET Core pipeline (routing, middleware,
/// BFF-static-file serving) with hermetic in-memory storage in the <c>Test</c> environment
/// (no local emulators or Docker required).
/// </summary>
public sealed class PoMiniGamesE2EFixture : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // E2E tests run under the "Test" environment so StartupSecretValidator skips its
        // secrets check and StorageExtensions uses hermetic Test in-memory storage unless
        // POMINIGAMES_TEST_STORAGE_CONNECTION_STRING targets a real Azure Storage account.
        builder.UseEnvironment("Test");

        builder.ConfigureAppConfiguration((_, cfg) =>
        {
            var cloudConn = Environment.GetEnvironmentVariable("POMINIGAMES_TEST_STORAGE_CONNECTION_STRING") ?? "";
            var overrides = new Dictionary<string, string?>
            {
                // Keep test hosts hermetic: no live Wikipedia or external quiz packs, a dry Racer track, no Key Vault.
                ["PoMiniGames:PoBrawl:Dossier:FetchWikipedia"] = "false",
                ["PoMiniGames:PoFunQuiz:OpenTrivia:Enabled"] = "false",
                ["PoMiniGames:Geo:FetchTerrain"] = "false",
                ["PoMiniGames:PoRacer:Weather"] = "clear",
                ["KeyVault:Uri"] = "",
                ["PoMiniGames:Storage:TableService:ConnectionString"] = cloudConn,
                ["PoMiniGames:Storage:TableService:Endpoint"] = "",
                ["PoMiniGames:Storage:TableService:AccountName"] = "",
                ["PoMiniGames:Storage:BlobService:ConnectionString"] = cloudConn,
                ["PoMiniGames:Storage:TableService:TableName"] = "pominigames-e2e",
            };
            cfg.AddInMemoryCollection(overrides);
        });
    }
}

[CollectionDefinition(Name)]
public sealed class PoMiniGamesE2ECollection : ICollectionFixture<PoMiniGamesE2EFixture>
{
    public const string Name = "PoMiniGames.E2E";
}

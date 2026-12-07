using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;

namespace PoMiniGames.Integration;

/// <summary>
/// Custom <see cref="WebApplicationFactory{TEntryPoint}"/> running under the <c>Test</c>
/// environment with hermetic in-memory storage (no local emulators or Docker required).
/// Real Azure Storage can be supplied via <c>POMINIGAMES_TEST_STORAGE_CONNECTION_STRING</c>.
/// </summary>
public class TestWebApplicationFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        // Integration tests run under "Test" so StartupSecretValidator's Test-skip branch activates
        // and StorageExtensions uses the hermetic Test in-memory storage clients when no cloud
        // storage connection string is supplied.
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
                ["PoMiniGames:Storage:TableService:TableName"] = "pominigames",
            };

            cfg.AddInMemoryCollection(overrides);
        });
    }

    /// <summary>
    /// Every test client sends default player identity headers (<c>X-Player-Id</c> / <c>X-Player-Initials</c>).
    /// Individual tests can override or remove these headers to assert other identities.
    /// </summary>
    protected override void ConfigureClient(HttpClient client)
    {
        client.DefaultRequestHeaders.Add("X-Player-Id", "test-user");
        client.DefaultRequestHeaders.Add("X-Player-Initials", "TST");
        base.ConfigureClient(client);
    }
}

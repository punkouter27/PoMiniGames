using System.Net;
using System.Text.Json.Nodes;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using PoMiniGames.Infrastructure;

namespace PoMiniGames.Integration;

/// <summary>
/// Verifies Azure Table Storage configuration guards: local storage emulators are refused
/// unconditionally, and the Test environment serves healthy in-memory storage without Docker.
/// </summary>
public sealed class StorageConfigurationIntegrationTests : IClassFixture<TestWebApplicationFactory>
{
    private readonly TestWebApplicationFactory _factory;

    public StorageConfigurationIntegrationTests(TestWebApplicationFactory factory) => _factory = factory;

    [Fact]
    public async Task RootHealthEndpoint_ReturnsHealthy_WithHermeticTestStorage()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = _factory.CreateClient();
        var response = await client.GetAsync("/health", ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);

        var json = JsonNode.Parse(await response.Content.ReadAsStringAsync(ct));
        json.Should().NotBeNull();

        var checks = json!["checks"]!.AsArray();
        var tableCheck = checks
            .Select(node => new
            {
                Name = node?["name"]?.GetValue<string>(),
                Status = node?["status"]?.GetValue<string>(),
            })
            .FirstOrDefault(node => string.Equals(node.Name, "AzureTableStorage", StringComparison.Ordinal));

        tableCheck.Should().NotBeNull();
        tableCheck!.Status.Should().Be("Healthy");
    }

    [Theory]
    [InlineData("UseDevelopmentStorage=true")]
    [InlineData("DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;TableEndpoint=http://127.0.0.1:10002/devstoreaccount1;")]
    [InlineData("http://localhost:10002/devstoreaccount1")]
    public void StorageResolution_RefusesLocalEmulatorStrings(string emulatorValue)
    {
        StorageExtensions.IsLocalEmulator(emulatorValue).Should().BeTrue();

        var act = () => StorageExtensions.ResolveTableServiceClient(
            connectionString: emulatorValue,
            endpoint: null,
            accountName: null,
            environment: null);

        act.Should().Throw<InvalidOperationException>()
            .WithMessage("*local storage emulator*");
    }
}

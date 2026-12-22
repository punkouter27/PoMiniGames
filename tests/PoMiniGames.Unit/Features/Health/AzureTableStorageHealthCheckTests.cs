using Azure;
using Azure.Core;
using Azure.Data.Tables;
using Azure.Data.Tables.Models;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using PoMiniGames.Infrastructure.HealthChecks;

namespace PoMiniGames.Unit.Features.Health;

public sealed class AzureTableStorageHealthCheckTests
{
    private static IConfiguration BuildConfig(Dictionary<string, string?>? values = null) =>
        new ConfigurationBuilder().AddInMemoryCollection(values ?? []).Build();

    [Fact]
    public async Task CheckHealthAsync_ReturnsHealthy_WhenServiceAndDataPlaneProbeSucceed()
    {
        var check = new AzureTableStorageHealthCheck(BuildConfig(), new StubTableServiceClient(dataPlaneException: null));

        var result = await check.CheckHealthAsync(new HealthCheckContext(), TestContext.Current.CancellationToken);

        result.Status.Should().Be(HealthStatus.Healthy);
    }

    [Fact]
    public async Task CheckHealthAsync_ReturnsDegraded_WhenDataPlaneReturns403()
    {
        var ex = new RequestFailedException(403, "Forbidden", "AuthorizationPermissionMismatch", null);
        var check = new AzureTableStorageHealthCheck(BuildConfig(), new StubTableServiceClient(dataPlaneException: ex));

        var result = await check.CheckHealthAsync(new HealthCheckContext(), TestContext.Current.CancellationToken);

        result.Status.Should().Be(HealthStatus.Degraded);
        result.Description.Should().Contain("403").And.Contain("Storage Table Data Contributor");
    }

    [Fact]
    public async Task CheckHealthAsync_ReturnsUnhealthy_WhenLocalEmulatorConfigured()
    {
        var config = BuildConfig(new Dictionary<string, string?>
        {
            ["PoMiniGames:Storage:TableService:ConnectionString"] = "UseDevelopmentStorage=true",
        });
        var check = new AzureTableStorageHealthCheck(config, new StubTableServiceClient(dataPlaneException: null));

        var result = await check.CheckHealthAsync(new HealthCheckContext(), TestContext.Current.CancellationToken);

        result.Status.Should().Be(HealthStatus.Unhealthy);
    }

    private sealed class StubTableServiceClient(Exception? dataPlaneException) : TableServiceClient
    {
        public override TableClient GetTableClient(string tableName) => new StubTableClient(dataPlaneException);

        public override Task<Response<TableServiceProperties>> GetPropertiesAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(Response.FromValue(new TableServiceProperties(), new StubResponse(200)));
    }

    private sealed class StubTableClient(Exception? dataPlaneException) : TableClient
    {
        public override Task<NullableResponse<T>> GetEntityIfExistsAsync<T>(
            string partitionKey,
            string rowKey,
            IEnumerable<string>? select = null,
            CancellationToken cancellationToken = default)
        {
            if (dataPlaneException is not null)
            {
                throw dataPlaneException;
            }

            return Task.FromResult<NullableResponse<T>>(new StubNullableResponse<T>(new StubResponse(404)));
        }
    }

    private sealed class StubNullableResponse<T>(Response raw) : NullableResponse<T>
    {
        public override bool HasValue => false;
        public override T Value => throw new InvalidOperationException("No value.");
        public override Response GetRawResponse() => raw;
    }

    private sealed class StubResponse(int status) : Response
    {
        public override int Status => status;
        public override string ReasonPhrase => status.ToString(System.Globalization.CultureInfo.InvariantCulture);
        public override Stream? ContentStream { get; set; }
        public override string ClientRequestId { get; set; } = string.Empty;
        public override void Dispose() { }
        protected override bool ContainsHeader(string name) => false;
        protected override IEnumerable<HttpHeader> EnumerateHeaders() => [];
        protected override bool TryGetHeader(string name, out string value) { value = string.Empty; return false; }
        protected override bool TryGetHeaderValues(string name, out IEnumerable<string> values) { values = []; return false; }
    }
}

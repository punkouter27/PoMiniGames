using Azure.Security.KeyVault.Secrets;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using PoMiniGames.Infrastructure;

namespace PoMiniGames.Unit;

/// <summary>Unit tests for <see cref="PrefixKeyVaultSecretManager"/>.</summary>
public sealed class PrefixKeyVaultSecretManagerTests
{
    private readonly PrefixKeyVaultSecretManager _sut = new("PoMiniGames");

    [Theory]
    // Load: only the app's own prefix, case-insensitively (key is null when the secret is not loaded).
    [InlineData("PoMiniGames--ConnectionStrings--Default", true, "PoMiniGames:ConnectionStrings:Default")] // exact prefix loads
    [InlineData("OtherApp--ConnectionStrings--Default", false, null)]   // another app's prefix does not
    [InlineData("pominiGAMES--SomeKey", true, null)]                    // prefix match is case-insensitive
    [InlineData("NoPrefix", false, null)]                               // no prefix separator at all
    // GetKey: double-dash becomes the configuration delimiter, one per segment, and the prefix is preserved.
    [InlineData("PoMiniGames--ApiKey", true, "PoMiniGames:ApiKey")]
    [InlineData("PoMiniGames--ApplicationInsights--ConnectionString", true, "PoMiniGames:ApplicationInsights:ConnectionString")]
    public void Load_AcceptsOnlySecretsWithThePrefix_AndGetKey_ReplacesDoubleDashWithDelimiter(
        string secretName, bool expectedLoad, string? expectedKeyColonForm)
    {
        _sut.Load(new SecretProperties(secretName)).Should().Be(expectedLoad);

        if (expectedKeyColonForm is null)
            return;
        var key = _sut.GetKey(new KeyVaultSecret(secretName, "value"));
        // Expected values are written with ':' for readability; compare against the
        // real delimiter so the test survives a (theoretical) delimiter change.
        key.Should().Be(expectedKeyColonForm.Replace(":", ConfigurationPath.KeyDelimiter));
        key.Should().StartWith($"PoMiniGames{ConfigurationPath.KeyDelimiter}");
    }
}

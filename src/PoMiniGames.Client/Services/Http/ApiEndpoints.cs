using Microsoft.AspNetCore.Components.WebAssembly.Hosting;

using PoMiniGames.Client.Services.Http;
using PoMiniGames.Client.Services.Interop;
using PoMiniGames.Client.Services.Play;
using PoMiniGames.Client.Services.Ui;
using PoMiniGames.Shared;

namespace PoMiniGames.Client.Services.Http;

/// <summary>
/// Absolute API endpoints: the base URL SignalR hubs (and any other transport that needs an absolute URL) target.
/// The app is served same-origin (the API host also serves the client), so the base is the page origin unless
/// <c>PoMiniGames:ApiBaseAddress</c> overrides it. The resolved base ends with a trailing slash so callers can
/// append hub paths directly (e.g. <c>Endpoints.ApiBase + </c><see cref="HubPaths.PoRacerLobby"/>).
/// </summary>
public sealed class ApiEndpoints
{
    private readonly string _base;

    public ApiEndpoints(IConfiguration configuration, IWebAssemblyHostEnvironment env)
    {
        var fromConfig =
            configuration["PoMiniGames:ApiBaseAddress"]
            ?? configuration["ApiBaseAddress"];

        if (!string.IsNullOrWhiteSpace(fromConfig))
        {
            _base = fromConfig.TrimEnd('/') + "/";
        }
        else
        {
            // Same origin: env.BaseAddress is the page origin and the API lives on it.
            _base = env.BaseAddress.TrimEnd('/') + "/";
        }
    }

    /// <summary>The absolute API base URL, always ending with a trailing slash.</summary>
    public string ApiBase => _base;

    /// <summary>Convenience: append a hub path and return the absolute URL.</summary>
    public string Hub(string relativePath) => _base + relativePath.TrimStart('/');
}

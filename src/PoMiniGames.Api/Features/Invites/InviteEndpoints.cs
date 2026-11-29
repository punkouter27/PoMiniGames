using System.Text;
using PoMiniGames.Features.Shared;
using QRCoder;

namespace PoMiniGames.Features.Invites;

/// <summary>
/// The QR code for a game's online lobby (<c>/api/invites/qr</c>), drawn by the lobby's
/// <c>InviteLink</c> so a second device can join by scanning. Push invites to past opponents were
/// removed on 2026-11-29: nothing ever let a device turn them on, so every invite reached nobody.
/// </summary>
public static class InviteEndpoints
{
    /// <summary>
    /// Games with an online lobby at <c>/{slug}/multi</c>: the allowlist for every link this slice
    /// writes, so a QR code can only ever open this app's own lobby.
    /// </summary>
    internal static readonly IReadOnlySet<string> OnlineGames =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "connectfive", "tictactoe", "couplequiz", "funquiz", "pobrawl", "pocabinet", "pomarblerace", "poracer", "povoxelstrike",
        };

    public static IEndpointRouteBuilder MapInviteEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGroup("/invites").WithTags("Invites").MapGet("/qr", (string? game, HttpContext http) =>
            {
                if (!OnlineGames.Contains(game ?? "")) return ApiValidation.InvalidField(nameof(game), "Unknown game.");
                http.Response.Headers.CacheControl = "private, max-age=3600";
                return Results.Text(
                    QrSvg($"{http.Request.Scheme}://{http.Request.Host}/{game!.ToLowerInvariant()}/multi"), "image/svg+xml");
            })
            .WithName("GetInviteQr")
            .WithSummary("A QR code for a game's online lobby on this host");

        return app;
    }

    /// <summary>One black path on white. Not themed: a scanner needs the contrast, whatever the page looks like.</summary>
    internal static string QrSvg(string text)
    {
        using var generator = new QRCodeGenerator();
        using var data = generator.CreateQrCode(text, QRCodeGenerator.ECCLevel.M);
        var size = data.ModuleMatrix.Count;
        var path = new StringBuilder();
        for (var y = 0; y < size; y++)
            for (var x = 0; x < size; x++)
                if (data.ModuleMatrix[y][x]) path.Append(System.Globalization.CultureInfo.InvariantCulture, $"M{x} {y}h1v1h-1z");

        return $"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {size} {size}\" shape-rendering=\"crispEdges\">"
             + $"<rect width=\"{size}\" height=\"{size}\" fill=\"#fff\"/><path fill=\"#000\" d=\"{path}\"/></svg>";
    }
}

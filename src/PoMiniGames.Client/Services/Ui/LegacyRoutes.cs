namespace PoMiniGames.Client.Services.Ui;

/// <summary>
/// The one redirect table: routes that were renamed but may still sit in a bookmark or a shared
/// link. <c>NotFound</c> consults it, so a renamed address lands on its new home instead of a
/// dead end. Nothing else keeps an old address alive.
/// </summary>
public static class LegacyRoutes
{
    private static readonly Dictionary<string, string> Moved = new(StringComparer.OrdinalIgnoreCase)
    {
        ["/pobrawl/ffa/play"] = "/pobrawl/ffa-play",
        ["/pobrawl/ffa/demo"] = "/pobrawl/ffa",
        ["/couplequiz/game"] = "/couplequiz/online",
    };

    /// <summary>The new address for a moved path (its query is the caller's to carry over), or false.</summary>
    public static bool TryResolve(string path, out string target)
    {
        var key = path.Length > 1 ? path.TrimEnd('/') : path;
        return Moved.TryGetValue(key, out target!);
    }
}

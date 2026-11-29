using PoMiniGames.Client.Services.Play;

namespace PoMiniGames.Client.Features.PoBrawl;

/// <summary>
/// How much show a Brawl fight puts on. Full (the default) adds the instant replay, balloon drop,
/// LED boards, frosted result glass, KO shatter, pyro, belt ceremony, campaign-map interlude and
/// the director's TV cuts; Simple is the fight and one result card. Stored as a plain localStorage
/// value (<c>pominigames:pobrawl-show</c> = "full" | "simple") that js/pobrawl/show.js reads too.
/// The settings row that set it went with the settings sheet (<c>080be6b6</c>), so only a value
/// saved before then can still pick Simple.
/// </summary>
public static class PoBrawlShowPrefs
{
    /// <summary>The localStorage key; js/pobrawl/show.js reads the same one.</summary>
    public const string StorageKey = "pominigames:pobrawl-show";

    /// <summary>True unless the player chose the Simple show: a missing key is Full.</summary>
    public static bool IsFull => LocalStorageService.GetItem<string>(StorageKey) != "simple";
}

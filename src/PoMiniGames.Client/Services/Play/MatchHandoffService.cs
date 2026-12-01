namespace PoMiniGames.Client.Services.Play;

/// <summary>
/// In-memory lobby-to-match handoff so games with one shared lobby never put internal
/// match codes into browser URLs (<c>?code=</c>).
/// </summary>
public sealed class MatchHandoffService
{
    private readonly Dictionary<string, string> _pending = new(StringComparer.OrdinalIgnoreCase);

    public void SetPendingCode(string game, string matchCode)
    {
        if (!string.IsNullOrWhiteSpace(game) && !string.IsNullOrWhiteSpace(matchCode))
            _pending[game] = matchCode.Trim().ToUpperInvariant();
    }

    public string? TakePendingCode(string game) =>
        _pending.Remove(game, out var code) ? code : null;
}

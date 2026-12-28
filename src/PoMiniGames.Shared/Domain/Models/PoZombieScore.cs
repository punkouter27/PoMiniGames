namespace PoMiniGames.Domain.Models;

/// <summary>
/// Bounds and invariants for submitted PoZombie 1-Player survival runs.
/// Demo runs are never submitted to the leaderboard.
/// </summary>
public static class PoZombieScore
{
    public const int Min = 0;
    public const int Max = 500_000;
    public const int MinWave = 1;
    public const int MaxWave = 200;
    public const int MaxKills = 5_000;
    public const double MaxSurvivalSeconds = 7_200;

    public static int Clamp(int score) => Math.Clamp(score, Min, Max);

    public static Dictionary<string, string[]> Validate(
        int score, int wave, int kills, int headshots, double survivalSeconds)
    {
        var errors = new Dictionary<string, string[]>();
        if (score is < Min or > Max)
            errors["score"] = [$"Score must be between {Min:N0} and {Max:N0}."];
        if (wave is < MinWave or > MaxWave)
            errors["wave"] = [$"Wave must be between {MinWave} and {MaxWave}."];
        if (kills is < 0 or > MaxKills)
            errors["kills"] = [$"Kills must be between 0 and {MaxKills:N0}."];
        if (headshots < 0 || headshots > kills)
            errors["headshots"] = ["Headshots must be between 0 and total kills."];
        if (!double.IsFinite(survivalSeconds) || survivalSeconds < 0 || survivalSeconds > MaxSurvivalSeconds)
            errors["survivalSeconds"] = [$"Survival time must be between 0 and {MaxSurvivalSeconds:N0} seconds."];
        return errors;
    }
}

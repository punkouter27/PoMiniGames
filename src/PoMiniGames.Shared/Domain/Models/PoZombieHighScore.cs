namespace PoMiniGames.Domain.Models;

/// <summary>
/// A single PoZombie best-run entry in Azure Table Storage. Higher score is better;
/// the descriptor keeps ONE ratcheted row per player.
/// </summary>
public sealed record PoZombieHighScore
{
    public string PlayerName { get; init; } = string.Empty;
    public string UserId { get; init; } = string.Empty;
    public bool IsGuest { get; init; }
    public int Score { get; init; }
    public int Wave { get; init; } = 1;
    public int Kills { get; init; }
    public int Headshots { get; init; }
    public double SurvivalSeconds { get; init; }
    public DateTimeOffset AchievedAtUtc { get; init; }
}

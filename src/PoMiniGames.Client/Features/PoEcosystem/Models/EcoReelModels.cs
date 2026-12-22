namespace PoMiniGames.Client.Features.PoEcosystem.Models;

public sealed record EcoReelPhoto(string Url, string Caption, string Filename);

public sealed record EcoReelClip(string Url, string Caption, string Filename);

public sealed class EcoReelState
{
    public List<EcoReelPhoto> Photos { get; set; } = [];
    public List<EcoReelClip> Clips { get; set; } = [];
    public bool Exposing { get; set; }
    public bool Recording { get; set; }
    public bool CanShare { get; set; }
    public bool CanRecord { get; set; }
}

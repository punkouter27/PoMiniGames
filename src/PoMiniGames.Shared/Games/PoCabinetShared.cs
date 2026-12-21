using System.Text.Json.Serialization;

namespace PoMiniGames.Shared.Games;

// ──────────────────────────────  Atmosphere wire  ──────────────────────────────

public sealed class PoCabinetAtmosphereWire
{
    public string SkyHex { get; set; } = "#0f1a3a";
    public double FogStart { get; set; }
    public double FogEnd { get; set; }
    public string FogHex { get; set; } = "#0f1a3a";
    public double AmbientIntensity { get; set; } = 0.5;
    public string GroundHex { get; set; } = "#888";
    /// <summary>Asphalt tint for the road ribbon (the ground is grass/sand/marble around it).</summary>
    public string RoadHex { get; set; } = "#3a3a40";
    public string AccentHex { get; set; } = "#888";
}

// ──────────────────────────────  Per-car state  ──────────────────────────────

/// <summary>
/// Wire shape for a single car in a snapshot. Trim-safe: every property is a
/// value type or a string — no reflection-heavy serialization shapes.
/// There is deliberately no dark/trim colour: the client derives it from
/// <see cref="Color"/>, and the per-car copy cost ~170 bytes of the 2 KB frame at 8 cars.
/// </summary>
public sealed class PoCabinetCarState
{
    public int Id { get; set; }
    public string Name { get; set; } = "";
    public string OfficialId { get; set; } = "";
    public string Color { get; set; } = "#ffffff";
    public double X { get; set; }
    public double Y { get; set; }
    public double Heading { get; set; }
    public double SpeedKmh { get; set; }
    public int Lap { get; set; }
    public double LapProgress { get; set; }
    public int Position { get; set; }
    public bool IsPlayer { get; set; }
    public bool Finished { get; set; }
    /// <summary>What the hits have cost the car (PoCabinetPhysics.Hurt): structure and engine
    /// 0..1, alignment -1..1 (+ pulls right). The owning client predicts with them, and every
    /// client smokes and dents the car by them. Left off the wire while 0 (most cars, most of
    /// the time): the 30 Hz snapshot is budgeted at 2 KB for 8 cars.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double Damage { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double Engine { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double Pull { get; set; }
    /// <summary>Structure or engine gone: out of the race, limping off the racing line.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool Wrecked { get; set; }
    /// <summary>This lap broke track limits (all four wheels past the edge): it will not count
    /// as a best lap.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool LapInvalid { get; set; }
    /// <summary>An AI driver's personality in a word ("Bruiser", "Late braker"; physics.js
    /// <c>archetype</c>), for the standings. Solo snapshots only; empty online.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Style { get; set; }
    /// <summary>
    /// Highest <see cref="PoCabinetInput.Seq"/> the server has applied to this car (0 for AI
    /// officials and in solo races). The owning client drops acknowledged inputs from its
    /// prediction history and replays the rest on top of this server state.
    /// </summary>
    public int AckSeq { get; set; }
}

// ──────────────────────────────  Dialogue event  ──────────────────────────────

public sealed class PoCabinetDialogueEvent
{
    public string OfficialId { get; set; } = "";
    public string Text { get; set; } = "";
    public long RaceTick { get; set; }
}

// ──────────────────────────────  Race snapshot  ──────────────────────────────

/// <summary>
/// Hub → client broadcast at 30 Hz. Sized for ≤ 2 KB at 8 cars: the eight
/// <see cref="PoCabinetCarState"/> rows are 11 doubles + 4 strings + 5 int/bool,
/// which System.Text.Json serializes at roughly 200 bytes each — well under the
/// budget. The contract test in <c>PoCabinetSharedContractTests</c> measures
/// the actual byte count and fails the build if it slips.
/// </summary>
public sealed class PoCabinetRaceSnapshot
{
    public string GameCode { get; set; } = "";
    public long ServerTimeMs { get; set; }
    public double ElapsedRaceTime { get; set; }
    public bool Started { get; set; }
    public int CountdownSeconds { get; set; }
    public bool Finished { get; set; }
    public int? LocalCarId { get; set; }
    public IReadOnlyList<PoCabinetCarState> Cars { get; set; } = new List<PoCabinetCarState>();
    public PoCabinetDialogueEvent? LatestDialogue { get; set; }
    public PoCabinetStaticWorld? Static { get; set; }
    /// <summary>Solo races only (race.js): the player's best lap, which the page submits at the
    /// finish. Online the best lap comes in the <c>RaceFinished</c> result instead.</summary>
    public double? BestLapSeconds { get; set; }
}

/// <summary>
/// Static world payload — sent once on join, and built locally for solo races, both via
/// <see cref="PoCabinetTrackGeometry.BuildStaticWorld"/>. CenterXY is a flat double array
/// (PoRacer pattern). There are no wall points: walls are the centerline offset by the half
/// width plus the run-off, which both physics implementations derive themselves.
/// </summary>
public sealed class PoCabinetStaticWorld
{
    public string TrackId { get; set; } = PoCabinetCatalog.DefaultTrackId;
    public string TrackName { get; set; } = "";
    public PoCabinetAtmosphereWire Atmosphere { get; set; } = new();
    public IReadOnlyList<double> CenterXY { get; set; } = new List<double>();
    public double TrackWidth { get; set; }
    public double MinX { get; set; }
    public double MinY { get; set; }
    public double MaxX { get; set; }
    public double MaxY { get; set; }
    public int TotalLaps { get; set; } = PoCabinetCatalog.TotalLaps;
    /// <summary>Road height per centerline sample (sim units); empty on a flat track. Drawn only.</summary>
    public IReadOnlyList<double> CenterZ { get; set; } = new List<double>();
    /// <summary>Point-to-point tracks: the centerline sample the finish line is on (0 = a circuit).
    /// Both physics copies turn it into the lap length.</summary>
    public int FinishIndex { get; set; }
    /// <summary>Centerline samples <c>[HiddenFrom, HiddenTo)</c> are the return link of a
    /// point-to-point track and are not drawn.</summary>
    public int HiddenFrom { get; set; }
    public int HiddenTo { get; set; }
    /// <summary>Cross slope per centerline sample (tan of the bank, + = right side higher); empty
    /// on an unbanked track. Drawn only.</summary>
    public IReadOnlyList<double> CenterBank { get; set; } = new List<double>();

    // Track features (PoCabinetTrackFeatures): computed once here, read by both physics copies
    // and the scene, so the road everyone drives on is the same to the last value.

    /// <summary>Road half width per centerline sample (sim units).</summary>
    public IReadOnlyList<double> HalfWidths { get; set; } = new List<double>();
    /// <summary>Run-off per sample on the left and right (<see cref="PoCabinetRunoff"/> as an int).</summary>
    public IReadOnlyList<int> RunoffLeft { get; set; } = new List<int>();
    public IReadOnlyList<int> RunoffRight { get; set; } = new List<int>();
    /// <summary>Apex kerb per sample: 0 none, ±1 a flat kerb on that side (+ = right), ±2 a raised one.</summary>
    public IReadOnlyList<int> Kerbs { get; set; } = new List<int>();
    /// <summary>The racing line per sample (lateral offset, sim units): where the rubber goes down.</summary>
    public IReadOnlyList<double> RacingLine { get; set; } = new List<double>();
    public IReadOnlyList<PoCabinetPatchWire> Patches { get; set; } = new List<PoCabinetPatchWire>();
    public IReadOnlyList<PoCabinetIslandWire> Islands { get; set; } = new List<PoCabinetIslandWire>();
    /// <summary>Which scenery, sky and props dress the track (the track id unless the definition names a theme).</summary>
    public string Theme { get; set; } = PoCabinetCatalog.DefaultTrackId;
    /// <summary>The lap's scenery zones, in order round the lap. Drawn only.</summary>
    public IReadOnlyList<PoCabinetZoneWire> Zones { get; set; } = new List<PoCabinetZoneWire>();
    /// <summary>The scan the lap drives through and where it stands, or null. Drawn only.</summary>
    public PoCabinetScanWire? Scan { get; set; }
    /// <summary>False where running wide does not void the lap (the house). Both physics copies read it.</summary>
    public bool TrackLimits { get; set; } = true;
}

/// <summary>Samples [From, To) (wrapping past the line when From &gt; To) are dressed as
/// <see cref="Theme"/>: capitol (the stadium), senate (the autumn hill), court (the scanned
/// basketball court) or maralago (the beach); house on the indoor track.</summary>
public sealed class PoCabinetZoneWire
{
    public int From { get; set; }
    public int To { get; set; }
    public string Theme { get; set; } = "";
}

/// <summary>
/// A scanned place the lap drives through (the basketball court: models/court.glb and its
/// Gaussian splat; the house: models/house.ksplat). <see cref="X"/>, <see cref="Y"/> is where
/// the scan's origin stands (sim units) and <see cref="Scale"/> how many sim units its metre is
/// drawn at; its floor is <see cref="FloorZ"/> sim units up. The court is drawn only within
/// <see cref="HalfLength"/> (along the scan's x, which lies along the sim's) and
/// <see cref="HalfWidth"/> metres of the origin, and inside that rectangle the scene's own
/// ground steps down out of its way; the house is drawn whole, and its rectangle holds the lap.
/// </summary>
public sealed class PoCabinetScanWire
{
    /// <summary>Which scan: "court" or "house" (models.js SCANS picks its files and how it is drawn).</summary>
    public string Id { get; set; } = "court";
    public double X { get; set; }
    public double Y { get; set; }
    public double Scale { get; set; } = 1;
    public double FloorZ { get; set; }
    public double HalfLength { get; set; }
    public double HalfWidth { get; set; }
}

/// <summary>A grip patch on samples [From, To) between two lateral offsets (sim units).</summary>
public sealed class PoCabinetPatchWire
{
    public int From { get; set; }
    public int To { get; set; }
    public double LatFrom { get; set; }
    public double LatTo { get; set; }
    public double DryGrip { get; set; } = 1;
    public double WetGrip { get; set; } = 1;
    public string Kind { get; set; } = "";
}

/// <summary>A road divider on samples [From, To) between two lateral offsets (sim units);
/// ShortSide (-1 left, +1 right) is the joker lane.</summary>
public sealed class PoCabinetIslandWire
{
    public int From { get; set; }
    public int To { get; set; }
    public double LatFrom { get; set; }
    public double LatTo { get; set; }
    public int ShortSide { get; set; }
}

// ──────────────────────────────  Player input  ──────────────────────────────

/// <summary>
/// One tick of player intent, analog whatever the device (input.js ramps the keyboard). Steer is
/// +1 = right, i.e. the heading-increasing direction in the sim's frame. Seq increases by one per
/// client tick and is echoed back as <see cref="PoCabinetCarState.AckSeq"/>.
/// </summary>
public sealed class PoCabinetInput
{
    public double Throttle { get; set; }
    public double Brake { get; set; }
    public double Steer { get; set; }
    public int Seq { get; set; }
}

// ──────────────────────────────  Multiplayer lobby  ──────────────────────────────

/// <summary>
/// One lobby seat on the shared lobby wire (<c>LobbyState&lt;PoCabinetLobbyPlayer&gt;</c>).
/// <see cref="ConnectionId"/> is the seat id. The claim id the race hub keys cars by
/// (<see cref="UserId"/>) is server-only and never serialized.
/// </summary>
public sealed record PoCabinetLobbyPlayer(
    string ConnectionId,
    string DisplayName,
    bool IsGuest,
    bool IsReady,
    string Color = "",
    string TrackId = PoCabinetCatalog.DefaultTrackId) : ILobbyPlayer
{
    /// <summary>Claim-derived player id the race grid is built from. Never sent to clients.</summary>
    [System.Text.Json.Serialization.JsonIgnore]
    public string UserId { get; init; } = "";
}

/// <summary>Grid arithmetic the lobby server and its page both read.</summary>
public static class PoCabinetLobbyRules
{
    /// <summary>The AI drivers on the grid: every slot the humans leave, so the field is always 64 cars.</summary>
    public static int BotSeats(int humans) =>
        Math.Max(0, PoCabinetCatalog.OnlineGridSize - humans);
}

// ──────────────────────────────  Final result  ──────────────────────────────

public sealed record PoCabinetFinalResult(
    string GameCode,
    IReadOnlyList<PoCabinetFinalEntry> Standings);

/// <summary>
/// One finisher. <see cref="TotalTimeSeconds"/> is race time from GO to the line (-1 when the
/// car was still running at the cut-off); <see cref="CarId"/> lets a client find its own row
/// by the <c>LocalCarId</c> it was given on join.
/// </summary>
public sealed record PoCabinetFinalEntry(
    int Position,
    string Name,
    bool IsPlayer,
    bool Finished,
    double TotalTimeSeconds,
    double BestLapSeconds = -1,
    int CarId = -1,
    bool Wrecked = false);

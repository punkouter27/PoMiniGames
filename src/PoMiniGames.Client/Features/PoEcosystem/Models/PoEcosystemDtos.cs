using System.Text.Json.Serialization;
using PoMiniGames.Shared.Games.PoEcosystem;

namespace PoMiniGames.Client.Features.PoEcosystem.Models;

// Flat records only — these cross the JS interop boundary through the source-generated
// serializer below, so the WASM trim analyzer sees no reflection.

/// <summary>
/// The species vocabulary the UI needs: the plural the sim uses in its log, and the token
/// each species is drawn with. One table, so adding a species is one edit rather than five.
/// </summary>
public static class EcoSpeciesInfo
{
    public const int Count = PoMiniGames.Shared.Validation.EcoAlertInput.SpeciesCount;

    public static readonly string[] Plural = ["Rabbits", "Deer", "Wolves", "Humans"];

    // Read through tokens (poecosystem.css), so the colour-blind palette in Settings can
    // re-point all four without touching a component.
    public static readonly string[] Colour =
    [
        "var(--poeco-species-0)", "var(--poeco-species-1)", "var(--poeco-species-2)", "var(--poeco-species-3)",
    ];

    /// <summary>The five heritable traits, in the sim's index order (sim/core/config.js TRAITS).</summary>
    public static readonly string[] Traits = ["boldness", "sociability", "curiosity", "greed", "diligence"];

    public static string PluralOf(int species) => Plural[Math.Clamp(species, 0, Count - 1)];
    public static string ColourOf(int species) => Colour[Math.Clamp(species, 0, Count - 1)];
}

/// <summary>World counters pushed twice a second by the sim worker.</summary>
public sealed record EcoStats(
    int Tick,
    int Speed,
    int Year,
    int Day,
    double DayFraction,
    int Alive,
    int Huts,
    int[] Counts,
    bool[] Extinct,
    int LastStanding,
    bool Silent,
    int Carcasses,
    double SimLag,
    int[] PopHistory,
    EcoNaturalEvents NaturalEvents,
    EcoAlmanac? Almanac = null,
    // Per-species trait means over time, flattened [sample * 20 + species * 5 + trait];
    // -1 marks an extinct species in that sample (the evolution chart skips it).
    double[]? TraitHistory = null,
    EcoTech? Tech = null,
    EcoWatched[]? Watched = null,
    int LineageCount = 0,
    TribeStateDto[]? Tribes = null,
    BuildingStateDto[]? Buildings = null,
    TradeCaravanDto[]? Caravans = null,
    int Season = 0,
    double SeasonProgress = 0.0,
    EcoWeather? Weather = null,
    int[]? Sick = null,
    EcoVariety[]? Varieties = null,
    int MaxGeneration = 0,
    EcoBiodiversity? Biodiversity = null,
    EcoFieldTelemetry? Fields = null,
    EcoPolicyTelemetry? Policy = null,
    EcoTribePlan[]? TribePlans = null,
    EcoGeoMeta? GeoMeta = null);

/// <summary>#1/#4 Ecological field telemetry (smoke visibility, flood surge, flow speed).</summary>
public sealed record EcoFieldTelemetry(double PeakSmoke, double PeakFlood, double PeakFlow, int VisibilityPct);

/// <summary>#14/#17 Local browser-only neural micro-policy telemetry.</summary>
public sealed record EcoPolicyTelemetry(string Mode, string PolicyId, int ByteSize, int InDim = 10, int HidDim = 12, int OutDim = 6);

/// <summary>#13 Decaying tribal cultural mood.</summary>
public sealed record EcoCulturalMood(string Mood, double Grief, double Triumph, double Valence);

/// <summary>#16 GOAP expedition plan and #13 cultural mood per tribe.</summary>
public sealed record EcoTribePlan(int TribeId, string[] Steps, string ActiveStep, string Bottleneck, double Progress, int Cost, EcoCulturalMood? CulturalMood = null);

/// <summary>#18 Real-world digital-twin terrain metadata.</summary>
public sealed record EcoGeoMeta(string Id, string Name, double Lat, double Lon, string Source, string[]? Landmarks = null);

/// <summary>#17 Browser RL Lab evolution result.</summary>
public sealed record EcoRlGeneration(int Generation, bool Improved, string PolicyId, double BaselineReward, double BestReward, double DeltaPct, double[] SurvivalCurve);

/// <summary>#19 GPU shader/light/LOD budget telemetry.</summary>
public sealed record EcoRenderBudget(int SmokeSteps, int LightClusters, int MaxLightsPerCluster, int ActivePlumes, string Backend);

/// <summary>The island's weather (sim/events/weather.js). Kind: 0 clear · 1 rain · 2 storm · 3 drought · 4 snow.</summary>
public sealed record EcoWeather(int Kind, string Name, double Intensity, double Wetness, int[]? Counts);

/// <summary>A named variety: a species whose mean personality drifted far enough to earn a name.</summary>
public sealed record EcoVariety(int Species, string Name, int Year);

/// <summary>Shannon diversity H', Pielou evenness J and species richness S.</summary>
public sealed record EcoBiodiversity(double Shannon, double Evenness, int Richness);

/// <summary>One timeline marker: an event worth remembering, where it happened (tile, -1 if nowhere).</summary>
public sealed record EcoLandmark(int Id, int Tick, int Year, string Kind, string Text, int Tile);

/// <summary>
/// The timeline's data: landmarks and one row per year [year, rabbits, deer, wolves, humans, tech, H'×1000].
/// </summary>
public sealed record EcoHistory(EcoLandmark[] Landmarks, int[][] Years);

/// <summary>One finder result: a living creature and where it stands.</summary>
public sealed record EcoFound(int Handle, string Name, int Species, double AgeYears, double Health, double Hunger, int Young, bool Sick, bool Watched, double X, double Z);

/// <summary>One decade kept by the time machine (sim/persistence/idb.js keyframes).</summary>
public sealed record EcoKeyframe(int Year, int Tick, int[]? Counts, long SavedAt);

/// <summary>The keyframes of the running world, and the year being visited (-1 in the present).</summary>
public sealed record EcoKeyframes(EcoKeyframe[] Frames, int Past);

/// <summary>The per-year rows read out of a shared island's snapshot, for the gallery's compare view.</summary>
public sealed record EcoIslandPeek(int Seed, int Year, int[][] Years);

/// <summary>
/// The naturalist lenses (render/creatureMeshes.js LENS): what every creature is coloured by.
/// 0–4 are the five traits; the rest read the frame's hunger, health, speed and kinship.
/// </summary>
public static class EcoLens
{
    public const int None = -1;
    public const int Hunger = 5;
    public const int Health = 6;
    public const int Thermal = 7;
    public const int Kin = 8;
    public const int Smoke = 9;
    public const int Policy = 10;

    /// <summary>Core naturalist lenses shown in the streamlined HUD menu.</summary>
    public static readonly (int Id, string Label, string Low, string High)[] All =
    [
        (None, "Species", "", ""),
        (Health, "Health", "dying", "healthy · purple = sick"),
        (Thermal, "Thermal", "at rest", "running"),
        (Kin, "Kinship", "strangers", "family of the creature on camera"),
    ];

    public static string LabelOf(int lens) => All.FirstOrDefault(l => l.Id == lens).Label ?? "Species";
}

/// <summary>What the printed field journal holds (index.js printJournal builds the page from it).</summary>
public sealed record EcoJournalPrint(string Title, string Subtitle, string Counts, string[] Landmarks, string[] Notes);

/// <summary>The minimap's data layers (render/minimap.js MAP_LAYERS).</summary>
public static class EcoMapLayer
{
    public static readonly (string Id, string Label, string What)[] All =
    [
        ("none", "Map", "The island as it is"),
        ("deaths", "Deaths", "Where creatures have died"),
        ("scent", "Scent", "Wind-advected prey, predator, food and smoke plumes"),
        ("flow", "Flow", "Shallow-water storm surges and surface advection"),
    ];
}

/// <summary>A field-guide card for the Almanac (host/naturalist.js: iNaturalist + Wikipedia).</summary>
public sealed record EcoSpeciesCard(int Species, string CommonName, string ScientificName, string PhotoUrl, string Attribution, string License, string Url, int Observations, string Summary);

/// <summary>The engine-owned viewing preferences the Settings panel edits.</summary>
public sealed record EcoSettings(
    string Palette,
    bool ReducedMotion,
    Dictionary<string, string[]> Bindings,
    Dictionary<string, string[]> Defaults,
    string[] Bindable,
    bool Gamepad);

/// <summary>
/// Lifetime world counters for the dashboard's almanac panel (sim/world.js). Stages is the
/// age pyramid flattened species-major: [species * 3 + (0 young, 1 adult, 2 old)].
/// </summary>
public sealed record EcoAlmanac(
    int[] Born,
    int[] Died,
    Dictionary<string, int> ByCause,
    int[] Stages,
    int HutsBuilt,
    int TreesFelled,
    string OldestName,
    int OldestSpecies,
    double OldestAge);

/// <summary>Where the tribe stands on its ladder (sim/behavior/tech.js).</summary>
public sealed record EcoTech(int Level, string Name, string Tribe, bool Campfire, bool Tower, int Fields);

/// <summary>One bookmarked creature, living or fallen.</summary>
public sealed record EcoWatched(int Handle, string Name, int Species, bool Alive, double AgeYears, string Cause);

/// <summary>One entry in the island-wide thought feed (dashboard).</summary>
public sealed record EcoThought(int Id, int Tick, int Handle, string Name, int Species, string Text);

public sealed record EcoNaturalEvents(int Lightning, int Rockslide, int Eruption);

/// <summary>
/// One line in the world log / HUD toasts. Births carry the child (Creature) and both
/// parents; deaths carry the creature — that is what lets the watch-list react.
/// </summary>
public sealed record EcoEvent(int Id, int Tick, string Kind, string Text, int? Species, string? Cause, int? Creature = null, int? Mother = null, int? Father = null, int? Level = null,
    // Diplomacy entries carry the action (sim/tribe/diplomacy.js); weather entries carry the kind.
    string? Action = null, int? Tile = null, int? Weather = null);

/// <summary>Everything the inspector popover shows about the creature under the crosshair.</summary>
public sealed record EcoDetail(
    int Handle,
    string Name,
    int Species,
    string SpeciesName,
    int Sex,
    double AgeYears,
    int LifeStage,
    double Hunger,
    double Thirst,
    double Health,
    double[] Traits,
    string Goal,
    string LastThought,
    string Mother,
    string Father,
    double X,
    double Y,
    double Z,
    bool Watched = false,
    int Children = 0,
    int Descendants = 0,
    int Generation = 0,
    bool Sick = false,
    double Stamina = 1.0,
    string? Gait = null,
    bool Injured = false,
    string? PolicyMode = null,
    double[]? PolicyProbs = null,
    string[]? Memories = null,
    string? MicroState = null,
    int GazeDeg = 0);

/// <summary>One node of a family tree (sim/creatures/lineage.js).</summary>
public sealed record EcoKin(int Handle, string Name, int Species, int Sex, bool Alive, string Cause, int BornTick, int DiedTick);

/// <summary>A creature's family: two generations up, its children, and the headline counts.</summary>
public sealed record EcoLineage(
    EcoKin Self,
    EcoKin? Mother,
    EcoKin? Father,
    EcoKin?[] Grandparents,
    EcoKin[] Children,
    int Siblings,
    int Descendants,
    int Generation);

[JsonSerializable(typeof(EcoStats))]
[JsonSerializable(typeof(EcoEvent[]))]
[JsonSerializable(typeof(EcoDetail))]
[JsonSerializable(typeof(EcoLineage))]
[JsonSerializable(typeof(EcoAlmanac))]
[JsonSerializable(typeof(EcoThought[]))]
[JsonSerializable(typeof(TribeStateDto[]))]
[JsonSerializable(typeof(BuildingStateDto[]))]
[JsonSerializable(typeof(TribeStateDto))]
[JsonSerializable(typeof(BuildingStateDto))]
[JsonSerializable(typeof(TradeCaravanDto[]))]
[JsonSerializable(typeof(TradeCaravanDto))]
[JsonSerializable(typeof(EcoHistory))]
[JsonSerializable(typeof(EcoSettings))]
[JsonSerializable(typeof(EcoSpeciesCard[]))]
[JsonSerializable(typeof(EcoFound[]))]
[JsonSerializable(typeof(EcoKeyframes))]
[JsonSerializable(typeof(EcoIslandPeek))]
[JsonSerializable(typeof(EcoJournalPrint))]
[JsonSerializable(typeof(EcoReelState))]
[JsonSerializable(typeof(EcoFieldTelemetry))]
[JsonSerializable(typeof(EcoPolicyTelemetry))]
[JsonSerializable(typeof(EcoCulturalMood))]
[JsonSerializable(typeof(EcoTribePlan))]
[JsonSerializable(typeof(EcoTribePlan[]))]
[JsonSerializable(typeof(EcoGeoMeta))]
[JsonSerializable(typeof(EcoRlGeneration))]
[JsonSerializable(typeof(EcoRenderBudget))]
[JsonSerializable(typeof(int[][]))]
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true)]
internal sealed partial class EcoJsonContext : System.Text.Json.Serialization.JsonSerializerContext;

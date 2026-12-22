using FluentAssertions;
using PoMiniGames.Features.PoEcosystem;
using PoMiniGames.Shared.Games.PoEcosystem;
using PoMiniGames.Client.Features.PoEcosystem.Models;

namespace PoMiniGames.Unit.Features.PoEcosystem;

/// <summary>
/// Pure contract checks for PoEcosystem's streamlined wire DTOs, lenses, and map layers.
/// </summary>
public sealed class PoEcosystemPureEdgesTests
{
    [Theory]
    [InlineData("contracts")]
    [InlineData("coupleAnswerValidation")]
    [InlineData("top20Contracts")]
    public void Ecosystem_PureEdges_HoldTheirContracts(string edge)
    {
        switch (edge)
        {
            case "contracts":
                {
                    var tribe = new TribeStateDto(
                        Id: 0,
                        Name: "Amber Clan",
                        BannerColor: "#d48806",
                        Tech: TechTier.Primitive,
                        Population: 8,
                        Warriors: 2,
                        Wood: 50,
                        Stone: 20,
                        Food: 120,
                        CenterX: 10.5f,
                        CenterZ: 15.2f,
                        TerritoryRadius: 28.0f,
                        Relations: [0, 1, 2]);

                    var building = new BuildingStateDto(
                        Id: 1,
                        TribeId: 0,
                        Kind: BuildingKind.Hut,
                        X: 12.0f,
                        Z: 14.5f,
                        Progress: 1.0f,
                        Health: 100.0f,
                        IsComplete: true);

                    var telemetry = new EcosystemTelemetryDeltaDto(
                        Year: 3,
                        Day: 4,
                        Tick: 1200,
                        Tribes: [tribe],
                        Buildings: [building],
                        RabbitCount: 35,
                        WolfCount: 5,
                        TotalHumanCount: 8,
                        IsYearMilestone: false);

                    var json = System.Text.Json.JsonSerializer.Serialize(telemetry, PoEcosystemJsonContext.Default.EcosystemTelemetryDeltaDto);
                    json.Should().NotBeNullOrWhiteSpace();

                    var restored = System.Text.Json.JsonSerializer.Deserialize(json, PoEcosystemJsonContext.Default.EcosystemTelemetryDeltaDto);
                    restored.Should().NotBeNull();
                    restored!.Tribes.Should().HaveCount(1);
                    restored.Tribes[0].Name.Should().Be("Amber Clan");
                    restored.Tribes[0].Tech.Should().Be(TechTier.Primitive);
                    restored.Buildings.Should().HaveCount(1);
                    restored.Buildings[0].Kind.Should().Be(BuildingKind.Hut);
                    break;
                }
            case "coupleAnswerValidation":
                {
                    var v = new PoMiniGames.Shared.Validation.CoupleAnswerInputValidator();
                    static PoMiniGames.Shared.Validation.CoupleAnswerInput In(string a) => new() { Answer = a };
                    v.Validate(In("pizza")).IsValid.Should().BeTrue();
                    v.Validate(In("")).IsValid.Should().BeFalse("empty is not an answer");
                    v.Validate(In("   ")).IsValid.Should().BeFalse("whitespace is not an answer");
                    v.Validate(In(new string('a', 61))).IsValid.Should().BeFalse("over the 60 character cap");
                    v.Validate(In("a\u0007b")).IsValid.Should().BeFalse("control characters are refused");
                    break;
                }
            case "top20Contracts":
                {
                    // Streamlined 4-lens & 4-layer menus
                    EcoLens.All.Should().HaveCount(4);
                    EcoLens.All.Select(l => l.Id).Should().BeEquivalentTo([EcoLens.None, EcoLens.Health, EcoLens.Thermal, EcoLens.Kin]);
                    EcoMapLayer.All.Should().HaveCount(4);
                    EcoMapLayer.All.Select(l => l.Id).Should().BeEquivalentTo(["none", "deaths", "scent", "flow"]);

                    var opts = new System.Text.Json.JsonSerializerOptions { PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true };

                    var rl = new EcoRlGeneration(1, true, "eco-es-g1-c0", 12.4, 14.1, 13.7, [12.4, 14.1]);
                    var rlJson = System.Text.Json.JsonSerializer.Serialize(rl, opts);
                    var rlRt = System.Text.Json.JsonSerializer.Deserialize<EcoRlGeneration>(rlJson, opts);
                    rlRt!.PolicyId.Should().Be("eco-es-g1-c0");
                    rlRt.BestReward.Should().BeApproximately(14.1, 0.001);

                    var budget = new EcoRenderBudget(12, 8, 16, 2, "webgpu");
                    var budgetJson = System.Text.Json.JsonSerializer.Serialize(budget, opts);
                    System.Text.Json.JsonSerializer.Deserialize<EcoRenderBudget>(budgetJson, opts)!.Backend.Should().Be("webgpu");

                    var plan = new EcoTribePlan(0, ["Scout fertile valley"], "Scout fertile valley", "food", 0.5, 2, new EcoCulturalMood("triumph", 0.1, 0.7, 0.6));
                    var planJson = System.Text.Json.JsonSerializer.Serialize(plan, opts);
                    System.Text.Json.JsonSerializer.Deserialize<EcoTribePlan>(planJson, opts)!.CulturalMood!.Mood.Should().Be("triumph");

                    var fields = new EcoFieldTelemetry(0.32, 0.14, 0.45, 78);
                    var fieldsJson = System.Text.Json.JsonSerializer.Serialize(fields, opts);
                    System.Text.Json.JsonSerializer.Deserialize<EcoFieldTelemetry>(fieldsJson, opts)!.VisibilityPct.Should().Be(78);
                    break;
                }
        }
    }
}

using System.Runtime.CompilerServices;
using FluentAssertions;
using PoMiniGames.Client.Services.BoardAi;
using PoMiniGames.Client.Features.ConnectFive;
using PoMiniGames.Client.Models;

namespace PoMiniGames.Unit.Services.BoardAi;

/// <summary>
/// The policy/value prior hook of <see cref="GridMcts"/> (#15) and the cache that feeds it from an
/// asynchronous net: nothing available means the search is exactly the playout search, priors that
/// are available steer it.
/// </summary>
public sealed class GridPriorTests
{
    private static readonly GridGeometry G = ConnectFiveAI.Geometry;
    private const int Iterations = 400;

    private static MctsResult Search(Func<GridPosition, (double[] Priors, double Value)?>? evaluator, int seed = 5)
    {
        var mcts = new GridMcts(G, new Random(seed)) { PriorEvaluator = evaluator };
        return mcts.Run(new GridPosition(G), 60_000, Iterations);
    }

    [Fact]
    public void Priors_SearchBehaviour()
    {
        NoPriors_LeavesTheSearchUnchanged();
        Priors_SteerTheSearchTowardTheirFavouriteMove();
    }

    private static void NoPriors_LeavesTheSearchUnchanged()
    {
        var plain = Search(null);
        var asked = 0;
        var silent = Search(_ => { asked++; return null; });

        asked.Should().BeGreaterThan(0, "the search does ask");
        silent.Moves.Should().Equal(plain.Moves);
        silent.Visits.Should().Equal(plain.Visits);
        silent.WinRates.Should().Equal(plain.WinRates);
    }

    private static void Priors_SteerTheSearchTowardTheirFavouriteMove()
    {
        // Every column equally likely except column 0, which the "net" loves.
        var favoured = (G.Rows - 1) * G.Cols;
        double[] Priors(GridPosition pos)
        {
            var p = new double[G.Total];
            var legal = new int[G.Total];
            var n = pos.GenMoves(legal);
            for (int i = 0; i < n; i++) p[legal[i]] = legal[i] == favoured ? 0.9 : 0.1 / (n - 1);
            return p;
        }

        var plain = Search(null);
        var steered = Search(pos => (Priors(pos), 0.5));

        VisitsOf(steered, favoured).Should().BeGreaterThan(VisitsOf(plain, favoured) * 2);
        VisitsOf(steered, favoured).Should().BeGreaterThan(Iterations / 2, "most of the search follows the prior");
    }

    private static int VisitsOf(MctsResult r, int move) => r.Visits[Array.IndexOf(r.Moves, move)];

    [Fact]
    public void Cache_Behaviour()
    {
        Cache_AnswersOnlyFromItsMemory_KeepsOneRequestOut_AndDecodesLegalPriors();
        Cache_AsksForTheShallowestPosition_WaitsOutASilentNet_AndGivesUpOnFailures();
    }

    private static void Cache_AnswersOnlyFromItsMemory_KeepsOneRequestOut_AndDecodesLegalPriors()
    {
        var gate = new TaskCompletionSource<float[]?>();
        var calls = 0;
        var cache = new GridPriorCache(G, (_, _) => { calls++; return gate.Task; });
        var pos = new GridPosition(G);
        for (int i = 0; i < G.Rows; i++) pos.Make(pos.Tops[0] * G.Cols); // column 0 filled to the top
        pos.Tops[0].Should().Be(-1);

        cache.Evaluate(pos).Should().BeNull();
        cache.Pump();
        cache.Evaluate(pos).Should().BeNull("a request for this position is out");
        cache.Pump();
        calls.Should().Be(1);

        // Column 0 is full, so its logit is ignored; column 4 is the favourite.
        var logits = new float[G.Cols + 1];
        logits[0] = 50;
        logits[4] = 3;
        logits[G.Cols] = 0.5f; // value for the mover
        gate.SetResult(logits);

        var hit = cache.Evaluate(pos);
        hit.Should().NotBeNull();
        var (priors, value) = hit!.Value;
        priors.Sum().Should().BeApproximately(1.0, 1e-9);
        priors[0].Should().Be(0, "a full column has no drop");
        var best = Array.IndexOf(priors, priors.Max());
        best.Should().Be(pos.Tops[4] * G.Cols + 4);
        // Mover's 0.5 is 0.75 for them; the mover here is player 1 after 7 plies? ToMove decides.
        value.Should().BeApproximately(pos.ToMove == 1 ? 0.75 : 0.25, 1e-6);
        cache.Hits.Should().BeGreaterThan(0);
    }

    private static void Cache_AsksForTheShallowestPosition_WaitsOutASilentNet_AndGivesUpOnFailures()
    {
        string? seen = null;
        var silent = true;
        var cache = new GridPriorCache(G, (cells, _) =>
        {
            seen = string.Concat(cells.Select(c => (char)('0' + c)));
            if (!silent) throw new InvalidOperationException("net down");
            return Task.FromResult<float[]?>(null);
        });
        var shallow = new GridPosition(G);
        var deep = new GridPosition(G);
        foreach (var col in new[] { 3, 4, 3, 4, 3 }) deep.Make(deep.Tops[col] * G.Cols + col);

        cache.Evaluate(shallow);
        cache.Evaluate(deep);
        cache.Pump();
        seen.Should().NotBeNull();
        seen!.Count(c => c != '0').Should().Be(0, "the empty board is shallower than the deep one");

        // A null answer is not a failure, but the cache does not ask again straight away.
        var p = new GridPosition(G);
        p.Make(p.Tops[2] * G.Cols + 2);
        cache.Evaluate(p);
        cache.Pump();
        cache.Requests.Should().Be(1);
        cache.GivenUp.Should().BeFalse();

        // A net that throws is dropped after a few tries.
        silent = false;
        var failing = new GridPriorCache(G, (_, _) => throw new InvalidOperationException("net down"));
        for (int i = 0; i < 6; i++)
        {
            var q = new GridPosition(G);
            q.Make(q.Tops[i] * G.Cols + i);
            failing.Evaluate(q);
            failing.Pump();
        }
        failing.GivenUp.Should().BeTrue();
        var before = failing.Requests;
        var r = new GridPosition(G);
        r.Make(r.Tops[8] * G.Cols + 8);
        failing.Evaluate(r);
        failing.Pump();
        failing.Requests.Should().Be(before);
    }

    [Fact]
    public async Task Net_PlaysAndShips()
    {
        await ConnectFiveAi_PumpsTheNetBetweenSlices_AndStillPlaysALegalMove();
        TheShippedNet_IsASmallValidOnnxFile();
    }

    private static async Task ConnectFiveAi_PumpsTheNetBetweenSlices_AndStillPlaysALegalMove()
    {
        var cache = new GridPriorCache(G, (_, _) => Task.FromResult<float[]?>([0, 0, 0, 0, 5, 0, 0, 0, 0, 0.1f]));
        var ai = new ConnectFiveAI(new Random(9)) { Priors = cache };
        var board = new ConnectFiveBoard();
        var rung = new AiRung(120, 8, 0, 100_000, 1, 0, 0, 0.0, UseMcts: true);

        var (row, col) = await ai.GetMoveAsync(board, Player.Red, rung, () => Task.Delay(1), TestContext.Current.CancellationToken);

        col.Should().BeInRange(0, ConnectFiveBoard.Cols - 1);
        row.Should().Be(board.GetTargetRow(col));
        cache.Requests.Should().BeGreaterThan(0);
        cache.Cached.Should().BeGreaterThan(0);

        ai.Priors = null; // back to playouts only
        var (_, again) = await ai.GetMoveAsync(board, Player.Red, rung with { BudgetMs = 20 }, () => Task.Delay(1), TestContext.Current.CancellationToken);
        again.Should().BeInRange(0, ConnectFiveBoard.Cols - 1);
    }

    private static void TheShippedNet_IsASmallValidOnnxFile()
    {
        var model = Path.Combine(RepoRoot(), "src", "PoMiniGames.Client", "wwwroot", "models", "boardai", "connectfive.onnx");
        File.Exists(model).Should().BeTrue("scripts/boardai/train.mjs wrote it");
        new FileInfo(model).Length.Should().BeInRange(10_000, 300_000);
        var bytes = File.ReadAllBytes(model);
        System.Text.Encoding.ASCII.GetString(bytes).Should().Contain("policy_logits").And.Contain("value");
    }

    private static string RepoRoot([CallerFilePath] string here = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "..", ".."));
}

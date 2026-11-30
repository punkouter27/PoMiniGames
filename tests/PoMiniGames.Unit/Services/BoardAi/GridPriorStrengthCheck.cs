using System.Runtime.CompilerServices;
using System.Text.Json;
using PoMiniGames.Client.Services.BoardAi;
using PoMiniGames.Client.Features.ConnectFive;
using Xunit.Abstractions;

namespace PoMiniGames.Unit.Services.BoardAi;

/// <summary>
/// Offline strength check for the Connect Five net: plays MCTS with the net's priors against plain MCTS at
/// the same think time (colours alternated, a few random opening plies for variety) using the weights that
/// scripts/boardai/train.mjs leaves in artifacts/boardai/cf-weights.json. A skipped test, run by hand after
/// retraining; the net is loaded here as plain arrays, the browser runs the same weights through ONNX.
/// </summary>
public sealed class GridPriorStrengthCheck(ITestOutputHelper output)
{
    private const int Games = 300;
    private const int ThinkMs = 40;

    [Fact(Skip = "Offline check: remove Skip after scripts/boardai/train.mjs to play priors-vs-playouts MCTS (about 4 minutes).")]
    public void Priors_VersusPlayouts_Match()
    {
        var net = Net.Load(Path.Combine(RepoRoot(), "artifacts", "boardai", "cf-weights.json"));
        Match(net, cached: false);
        Match(net, cached: true);
    }

    /// <param name="cached">
    /// True: the browser's way, a GridPriorCache that answers from memory and is fed between 8 ms slices (here with
    /// no latency at all). False: the net answers for every leaf of the tree at once (an upper bound).
    /// </param>
    private void Match(Net net, bool cached)
    {
        var g = ConnectFiveAI.Geometry;
        int[] results = new int[Games]; // +1 priors win, -1 loss, 0 draw
        Parallel.For(0, Games, new ParallelOptions { MaxDegreeOfParallelism = 6 }, game =>
        {
            var rng = new Random(100 + game);
            var cache = new GridPriorCache(g, (cells, toMove) => Task.FromResult<float[]?>(net.Raw(cells, toMove)), useValue: false);
            var withPriors = new GridMcts(g, new Random(rng.Next()))
            {
                PriorEvaluator = cached ? cache.Evaluate : pos => net.Evaluate(pos, useValue: false),
            };
            var plain = new GridMcts(g, new Random(rng.Next()));
            var priorsAre = game % 2 == 0 ? 1 : 2;
            var pos = new GridPosition(g);
            var buf = new int[g.Total];
            for (var ply = 0; ply < 60; ply++)
            {
                var n = pos.GenMoves(buf);
                if (n == 0) break;
                int move;
                if (ply < 2 + game % 3) move = buf[rng.Next(n)];
                else if (pos.ToMove != priorsAre) move = plain.Run(pos, ThinkMs).Move;
                else if (!cached) move = withPriors.Run(pos, ThinkMs).Move;
                else move = withPriors.RunAsync(pos, ThinkMs, 8, () => { cache.Pump(); return Task.CompletedTask; }).GetAwaiter().GetResult().Move;
                var mover = pos.ToMove;
                if (pos.Make(move)) { results[game] = mover == priorsAre ? 1 : -1; break; }
            }
        });

        var wins = results.Count(r => r > 0);
        var losses = results.Count(r => r < 0);
        output.WriteLine($"MCTS {ThinkMs} ms, priors {(cached ? "from the cache (browser style)" : "for every leaf")}: with net priors {wins} wins, {losses} losses, {Games - wins - losses} draws over {Games} games (score {(wins + 0.5 * (Games - wins - losses)) / Games:P1})");
    }

    private static string RepoRoot([CallerFilePath] string here = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "..", ".."));

    private sealed class Net
    {
        private int _in, _h1, _h2;
        private float[] _w1 = [], _b1 = [], _w2 = [], _b2 = [], _wp = [], _bp = [], _wv = [], _bv = [];

        public static Net Load(string path)
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(path));
            var root = doc.RootElement;
            var p = root.GetProperty("params");
            float[] Arr(string name) => p.GetProperty(name).EnumerateArray().Select(e => e.GetSingle()).ToArray();
            var hidden = root.GetProperty("hidden").EnumerateArray().Select(e => e.GetInt32()).ToArray();
            return new Net
            {
                _in = root.GetProperty("inputs").GetInt32(),
                _h1 = hidden[0],
                _h2 = hidden[1],
                _w1 = Arr("W1"),
                _b1 = Arr("b1"),
                _w2 = Arr("W2"),
                _b2 = Arr("b2"),
                _wp = Arr("Wp"),
                _bp = Arr("bp"),
                _wv = Arr("Wv"),
                _bv = Arr("bv"),
            };
        }

        /// <summary>Nine column logits then the mover's value, like the ONNX file.</summary>
        public float[] Raw(byte[] cells, int toMove)
        {
            var total = cells.Length;
            var x = new float[_in];
            for (var i = 0; i < total; i++)
            {
                if (cells[i] == toMove) x[i] = 1;
                else if (cells[i] != 0) x[total + i] = 1;
            }
            var h1 = Dense(x, _w1, _b1, _h1, relu: true);
            var h2 = Dense(h1, _w2, _b2, _h2, relu: true);
            return [.. Dense(h2, _wp, _bp, 9, relu: false), MathF.Tanh(Dense(h2, _wv, _bv, 1, relu: false)[0])];
        }

        public (double[] Priors, double Value)? Evaluate(GridPosition pos, bool useValue)
        {
            var g = pos.Geometry;
            var raw = Raw(pos.Cells, pos.ToMove);
            var logits = raw;
            var value = raw[g.Cols];

            var priors = new double[g.Total];
            var max = float.NegativeInfinity;
            for (var c = 0; c < g.Cols; c++) if (pos.Tops[c] >= 0 && logits[c] > max) max = logits[c];
            double sum = 0;
            for (var c = 0; c < g.Cols; c++)
            {
                if (pos.Tops[c] < 0) continue;
                priors[pos.Tops[c] * g.Cols + c] = Math.Exp(logits[c] - max);
                sum += priors[pos.Tops[c] * g.Cols + c];
            }
            for (var i = 0; i < priors.Length; i++) priors[i] /= sum;
            return (priors, useValue ? (pos.ToMove == 1 ? (value + 1) / 2 : (1 - value) / 2) : double.NaN);
        }

        private static float[] Dense(float[] x, float[] w, float[] b, int n, bool relu)
        {
            var y = (float[])b.Clone();
            for (var i = 0; i < x.Length; i++)
            {
                if (x[i] == 0) continue;
                for (var j = 0; j < n; j++) y[j] += x[i] * w[i * n + j];
            }
            if (relu) for (var j = 0; j < n; j++) y[j] = Math.Max(0, y[j]);
            return y;
        }
    }
}

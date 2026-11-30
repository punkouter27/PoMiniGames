using System.Runtime.CompilerServices;
using PoMiniGames.Client.Services.BoardAi;
using PoMiniGames.Client.Features.ConnectFive;

namespace PoMiniGames.Unit.Services.BoardAi;

/// <summary>
/// Offline data generator for the Connect Five policy/value net (scripts/boardai/train.mjs). A
/// skipped test, like the opening-book generator: remove the Skip and run it, and it writes
/// artifacts/boardai/cf-selfplay.bin (git-ignored). Each record is one position seen in
/// MCTS self-play: 63 cells (0 empty, 1 red, 2 yellow), the side to move, the search policy
/// (9 float32 visit shares, one per column) and the game result for the side to move (-1/0/+1).
/// </summary>
public sealed class GridSelfPlayGenerator
{
    private const int Games = 1200;
    private const int SearchMs = 60;

    [Fact(Skip = "Offline generator: remove Skip to write artifacts/boardai/cf-selfplay.bin (about 8 minutes).")]
    public void Generate_ConnectFiveSelfPlay()
    {
        var g = ConnectFiveAI.Geometry;
        var all = new List<byte[]>[Games];
        Parallel.For(0, Games, new ParallelOptions { MaxDegreeOfParallelism = 8 }, game => all[game] = PlayGame(g, game));

        var dir = Path.Combine(RepoRoot(), "artifacts", "boardai");
        Directory.CreateDirectory(dir);
        using var file = File.Create(Path.Combine(dir, "cf-selfplay.bin"));
        foreach (var records in all)
        {
            foreach (var r in records) file.Write(r);
        }
    }

    private static List<byte[]> PlayGame(GridGeometry g, int game)
    {
        var rng = new Random(9_000 + game);
        var pos = new GridPosition(g);
        var mcts = new GridMcts(g, rng);
        var buf = new int[g.Total];
        var pending = new List<(byte[] Cells, int ToMove, float[] Policy)>();
        var randomPlies = 2 + rng.Next(3);
        var winner = 0;

        for (var ply = 0; ; ply++)
        {
            var n = pos.GenMoves(buf);
            if (n == 0) break;
            int move;
            if (ply < randomPlies)
            {
                move = buf[rng.Next(n)];
            }
            else
            {
                var r = mcts.Run(pos, SearchMs);
                var total = r.Visits.Sum();
                var policy = new float[g.Cols];
                for (var i = 0; i < r.Moves.Length; i++) policy[r.Moves[i] % g.Cols] = total == 0 ? 0 : (float)r.Visits[i] / total;
                pending.Add(((byte[])pos.Cells.Clone(), pos.ToMove, policy));

                // Sample in proportion to visits for the first dozen plies, then play the most visited.
                move = r.Move;
                if (ply < 12 && total > 0)
                {
                    var roll = rng.NextDouble() * total;
                    for (var i = 0; i < r.Moves.Length; i++)
                    {
                        roll -= r.Visits[i];
                        if (roll <= 0) { move = r.Moves[i]; break; }
                    }
                }
            }

            var mover = pos.ToMove;
            if (pos.Make(move)) { winner = mover; break; }
        }

        var records = new List<byte[]>(pending.Count);
        foreach (var (cells, toMove, policy) in pending)
        {
            var record = new byte[cells.Length + 1 + policy.Length * 4 + 1];
            cells.CopyTo(record, 0);
            record[cells.Length] = (byte)toMove;
            Buffer.BlockCopy(policy, 0, record, cells.Length + 1, policy.Length * 4);
            record[^1] = (byte)(sbyte)(winner == 0 ? 0 : winner == toMove ? 1 : -1);
            records.Add(record);
        }
        return records;
    }

    private static string RepoRoot([CallerFilePath] string here = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "..", ".."));
}

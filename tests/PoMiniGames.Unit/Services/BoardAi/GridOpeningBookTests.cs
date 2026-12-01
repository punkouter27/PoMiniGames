using System.Diagnostics;
using System.Runtime.CompilerServices;
using FluentAssertions;
using PoMiniGames.Client.Services.BoardAi;
using PoMiniGames.Client.Features.ConnectFive;
using PoMiniGames.Client.Features.TicTacToe;

namespace PoMiniGames.Unit.Services.BoardAi;

/// <summary>
/// The generated deep opening books (Connect Five, Tic-Tac-Toe) used by the top rung. The
/// generator is a skipped test: remove the Skip, run it once, and it rewrites the two
/// *DeepBook.g.cs files next to the game code.
/// </summary>
[Collection(TimeBudgetGroup.Name)]
public sealed class GridOpeningBookTests
{
    private const int MaxBookBytes = 50 * 1024;

    [Theory]
    [InlineData("ConnectFive")]
    [InlineData("TicTacToe")]
    public void ShippedBook_IsSmallAndEveryStoredMoveIsLegal(string game)
    {
        var (geometry, book, data) = Describe(game);
        data.Length.Should().BeLessThanOrEqualTo(MaxBookBytes);
        book.Count.Should().BeGreaterThan(0, "the generator has been run");

        var empty = new GridPosition(geometry);
        book.TryGet(empty, out _).Should().BeTrue();

        // Random walks through the opening: whenever the book knows a position its move must be legal.
        var rng = new Random(7);
        var buf = new int[geometry.Total];
        int hits = 0;
        for (int walk = 0; walk < 400; walk++)
        {
            var pos = new GridPosition(geometry);
            for (int ply = 0; ply < 10; ply++)
            {
                if (book.Contains(pos))
                {
                    book.TryGet(pos, out var cell).Should().BeTrue("a stored move must be legal");
                    var legal = pos.GenMoves(buf);
                    buf.Take(legal).Should().Contain(cell);
                    hits++;
                }
                var count = pos.GenMoves(buf);
                if (count == 0 || pos.Make(buf[rng.Next(count)])) break;
            }
        }
        hits.Should().BeGreaterThan(400);

        book.Entries.Values.Should().OnlyContain(v => v < geometry.Total);
    }

    [Fact]
    public void Book_Behaviour()
    {
        BookHit_SkipsTheSearchAndOnlyTheTopRungUsesIt();
        BookMirror_MapsTheStoredMoveAcrossTheBoard();
    }

    private static void BookHit_SkipsTheSearchAndOnlyTheTopRungUsesIt()
    {
        var g = ConnectFiveAI.Geometry;
        var empty = new GridPosition(g);
        var stored = (g.Rows - 1) * g.Cols + 2;
        var book = new GridOpeningBook([new KeyValuePair<ulong, byte>(empty.Hash, (byte)stored)]);
        var engine = new GridAiEngine(g, new Random(3), deepBook: book);

        var slow = new AiRung(4_000, 14, 0, 100_000, 1, 0, 0, 0.0, DeepBook: true);
        var sw = Stopwatch.StartNew();
        var cell = engine.Choose(empty, slow);
        sw.Stop();
        cell.Should().Be(stored);
        sw.ElapsedMilliseconds.Should().BeLessThan(500, "a book hit never searches");

        // Without the flag the book is ignored and the search runs.
        var searched = engine.Choose(empty, slow with { DeepBook = false, BudgetMs = 20, MaxDepth = 3 });
        searched.Should().BeGreaterThanOrEqualTo(0);
        searched.Should().NotBe(stored);

        // An illegal stored move is never played (row 0 of an empty gravity board is not droppable).
        var bad = new GridOpeningBook([new KeyValuePair<ulong, byte>(empty.Hash, 0)]);
        bad.TryGet(empty, out _).Should().BeFalse();
        new GridAiEngine(g, new Random(3), deepBook: bad)
            .Choose(empty, slow with { BudgetMs = 20, MaxDepth = 3 }).Should().NotBe(0);
    }

    private static void BookMirror_MapsTheStoredMoveAcrossTheBoard()
    {
        var g = ConnectFiveAI.Geometry;
        var pos = new GridPosition(g);
        pos.Make(pos.Tops[2] * g.Cols + 2);
        var mirror = new GridPosition(g);
        mirror.Make(mirror.Tops[g.Cols - 3] * g.Cols + (g.Cols - 3));
        var reply = (g.Rows - 1) * g.Cols + 3;
        var book = new GridOpeningBook([new KeyValuePair<ulong, byte>(pos.Hash, (byte)reply)]);
        book.TryGet(mirror, out var cell).Should().BeTrue();
        cell.Should().Be(g.MirrorCell[reply]);
    }

    private static (GridGeometry, GridOpeningBook, string) Describe(string game) => game == "ConnectFive"
        ? (ConnectFiveAI.Geometry, ConnectFiveDeepBook.Book.Value, ConnectFiveDeepBook.Data)
        : (TicTacToeAI.Geometry, TicTacToeDeepBook.Book.Value, TicTacToeDeepBook.Data);

    // ---- generator -------------------------------------------------------------------------

    [Fact(Skip = "Offline generator: remove Skip and run once to rewrite ConnectFiveDeepBook.g.cs / TicTacToeDeepBook.g.cs (about 5 minutes).")]
    public void Generate_DeepOpeningBooks()
    {
        var features = Path.Combine(RepoRoot(), "src", "PoMiniGames.Client", "Features");
        Write(Path.Combine(features, "ConnectFive", "ConnectFiveDeepBook.g.cs"), "ConnectFive",
            Generate(ConnectFiveAI.Geometry, [1, 5, 4, 3, 3, 3, 2, 0], 8, 700, 500));
        Write(Path.Combine(features, "TicTacToe", "TicTacToeDeepBook.g.cs"), "TicTacToe",
            Generate(TicTacToeAI.Geometry, [1, 4, 4, 3, 3, 2, 2, 0], 8, 700, 500));
    }

    private static string RepoRoot([CallerFilePath] string here = "") =>
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "..", ".."));

    private static void Write(string path, string game, GridOpeningBook book)
    {
        File.WriteAllText(path,
            "// <auto-generated>Written by the skipped GridOpeningBookTests.Generate_DeepOpeningBooks test in PoMiniGames.Unit.</auto-generated>\n" +
            "using PoMiniGames.Client.Services.BoardAi;\n\n" +
            $"namespace PoMiniGames.Client.Features.{game};\n\n" +
            $"public static class {game}DeepBook\n{{\n" +
            $"    public const string Data = \"{book.ToBase64()}\";\n\n" +
            "    public static readonly Lazy<GridOpeningBook> Book = new(() => GridOpeningBook.FromBase64(Data));\n}\n");
    }

    /// <summary>
    /// Breadth-first through the opening. Each position gets a deep negamax (all root scores)
    /// plus MCTS; the book move is the negamax best, unless MCTS prefers a move the negamax
    /// scores within 40 points of it. Children are the best and the next plausible replies.
    /// </summary>
    private static GridOpeningBook Generate(GridGeometry g, int[] fanout, int maxPlies, int searchMs, int mctsMs)
    {
        var book = new GridOpeningBook([]);
        var seen = new HashSet<ulong>();
        var level = new List<int[]> { Array.Empty<int>() };
        for (int ply = 0; ply < maxPlies && level.Count > 0; ply++)
        {
            var results = new (int[] Seq, int Move, int[] Children)?[level.Count];
            var plyNow = ply;
            Parallel.For(0, level.Count, new ParallelOptions { MaxDegreeOfParallelism = 6 }, i =>
            {
                var pos = Replay(g, level[i]);
                var search = new GridSearch(g, 18);
                var r = search.Run(pos, searchMs, 16, wantScores: true);
                if (r.Move < 0) return;
                var order = Enumerable.Range(0, r.Moves.Length).OrderByDescending(k => r.Scores[k]).ToArray();
                var best = r.Moves[order[0]];
                var mcts = new GridMcts(g, new Random(1234 + i)).Run(pos, mctsMs);
                if (mcts.Move >= 0 && mcts.Move != best)
                {
                    var k = Array.IndexOf(r.Moves, mcts.Move);
                    if (k >= 0 && r.Scores[order[0]] - r.Scores[k] <= 40 && Math.Abs(r.Scores[order[0]]) < GridSearch.Mate - 1000) best = mcts.Move;
                }
                var children = new List<int> { best };
                foreach (var k in order)
                {
                    if (children.Count >= fanout[plyNow]) break;
                    if (!children.Contains(r.Moves[k])) children.Add(r.Moves[k]);
                }
                results[i] = (level[i], best, [.. children]);
            });

            var next = new List<int[]>();
            foreach (var res in results)
            {
                if (res is null) continue;
                var (seq, move, children) = res.Value;
                book.Add(Replay(g, seq), move);
                foreach (var child in children)
                {
                    var p = Replay(g, seq);
                    if (p.Make(child)) continue;
                    if (seen.Contains(p.Hash) || seen.Contains(p.MirrorHash())) continue;
                    seen.Add(p.Hash);
                    next.Add([.. seq, child]);
                }
            }
            level = next;
        }
        return book;
    }

    private static GridPosition Replay(GridGeometry g, int[] seq)
    {
        var pos = new GridPosition(g);
        foreach (var m in seq) pos.Make(m);
        return pos;
    }
}

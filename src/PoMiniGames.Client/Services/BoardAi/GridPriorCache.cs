namespace PoMiniGames.Client.Services.BoardAi;

/// <summary>
/// The non-blocking bridge between <see cref="GridMcts.PriorEvaluator"/> and an asynchronous
/// policy/value net (ONNX Runtime Web in the browser). <see cref="Evaluate"/> answers from a cache
/// keyed by the position's Zobrist hash and returns null on a miss, so the search never waits;
/// a miss only records what the net should look at next. <see cref="Pump"/>, called between
/// search slices, sends that one position (the shallowest asked since the last pump, since those
/// are the nodes a search keeps coming back to) if nothing is in flight. The result lands in the
/// cache whenever it arrives, and a position asked for again is served from it.
/// </summary>
/// <remarks>
/// The net sees the board from the mover's side and returns one logit per column followed by a
/// value in -1..1 for the mover; this class masks full columns, takes the softmax, puts each
/// column's prior on the cell a drop lands on, and turns the value into player 1's win chance.
/// Only gravity (column-drop) boards are supported.
/// </remarks>
public sealed class GridPriorCache
{
    /// <summary>
    /// Asks the net for <c>Cols + 1</c> numbers (logits then value) for these cells and mover. Null means "no answer
    /// right now" (the model is still loading, or timed out): nothing is held against the net, and the cache asks
    /// again after <see cref="RetryAfter"/>. Throwing, or an answer of the wrong size, counts as a failure.
    /// </summary>
    public delegate Task<float[]?> Fetch(byte[] cells, int toMove);

    private const int Capacity = 4096;
    private const int FailuresBeforeGivingUp = 3;
    private const int SilencesBeforeGivingUp = 60;

    /// <summary>How long after a null answer the cache waits before asking again.</summary>
    public static readonly TimeSpan RetryAfter = TimeSpan.FromMilliseconds(250);

    private readonly GridGeometry _g;
    private readonly Fetch _fetch;
    private readonly Dictionary<ulong, (double[] Priors, double Value)> _cache = [];

    private readonly byte[] _wantCells;
    private ulong _wantHash;
    private int _wantToMove;
    private int _wantCount = int.MaxValue;
    private bool _inFlight;
    private ulong _inFlightHash;
    private int _failures;
    private int _silences;
    private long _retryAt;
    private readonly bool _useValue;

    /// <param name="useValue">False when the net's value head has no skill: priors steer the search, playouts alone judge positions.</param>
    public GridPriorCache(GridGeometry geometry, Fetch fetch, bool useValue = true)
    {
        _useValue = useValue;
        if (!geometry.Gravity) throw new ArgumentException("Policy priors are per column, so the board must use gravity.", nameof(geometry));
        _g = geometry;
        _fetch = fetch;
        _wantCells = new byte[geometry.Total];
    }

    public int Hits { get; private set; }
    public int Misses { get; private set; }
    public int Requests { get; private set; }
    public int Cached => _cache.Count;

    /// <summary>True once the net has failed repeatedly; the search then runs on playouts alone.</summary>
    public bool GivenUp => _failures >= FailuresBeforeGivingUp || _silences >= SilencesBeforeGivingUp;

    /// <summary>The <see cref="GridMcts.PriorEvaluator"/>: cached answer or null, never a wait.</summary>
    public (double[] Priors, double Value)? Evaluate(GridPosition pos)
    {
        if (_cache.TryGetValue(pos.Hash, out var hit))
        {
            Hits++;
            return hit;
        }
        Misses++;
        if (GivenUp || pos.IsFull || (_inFlight && pos.Hash == _inFlightHash)) return null;
        if (pos.Count <= _wantCount)
        {
            Array.Copy(pos.Cells, _wantCells, _wantCells.Length);
            _wantHash = pos.Hash;
            _wantToMove = pos.ToMove;
            _wantCount = pos.Count;
        }
        return null;
    }

    /// <summary>Sends the wanted position to the net unless a request is already out. Call between search slices.</summary>
    public void Pump()
    {
        if (_inFlight || GivenUp || _wantCount == int.MaxValue || Environment.TickCount64 < _retryAt) return;
        var hash = _wantHash;
        var toMove = _wantToMove;
        var cells = (byte[])_wantCells.Clone();
        _wantCount = int.MaxValue;
        if (_cache.ContainsKey(hash)) return;
        _inFlight = true;
        _inFlightHash = hash;
        Requests++;
        _ = RunAsync(hash, cells, toMove);
    }

    private async Task RunAsync(ulong hash, byte[] cells, int toMove)
    {
        try
        {
            var raw = await _fetch(cells, toMove);
            if (raw is null) { _silences++; _retryAt = Environment.TickCount64 + (long)RetryAfter.TotalMilliseconds; return; }
            if (raw.Length != _g.Cols + 1) { _failures++; return; }
            if (_cache.Count >= Capacity) _cache.Clear();
            _cache[hash] = Decode(raw, cells, toMove);
            _failures = 0;
            _silences = 0;
        }
        catch (Exception)
        {
            _failures++;
        }
        finally
        {
            _inFlight = false;
        }
    }

    private (double[] Priors, double Value) Decode(float[] raw, byte[] cells, int toMove)
    {
        var priors = new double[_g.Total];
        var landing = new int[_g.Cols];
        double max = double.NegativeInfinity;
        for (int c = 0; c < _g.Cols; c++)
        {
            landing[c] = -1;
            for (int r = _g.Rows - 1; r >= 0; r--)
            {
                if (cells[r * _g.Cols + c] != 0) continue;
                landing[c] = r * _g.Cols + c;
                break;
            }
            if (landing[c] >= 0 && raw[c] > max) max = raw[c];
        }
        double sum = 0;
        for (int c = 0; c < _g.Cols; c++)
        {
            if (landing[c] < 0) continue;
            priors[landing[c]] = Math.Exp(raw[c] - max);
            sum += priors[landing[c]];
        }
        if (sum > 0)
        {
            for (int c = 0; c < _g.Cols; c++)
            {
                if (landing[c] >= 0) priors[landing[c]] /= sum;
            }
        }

        var mover = Math.Clamp(raw[_g.Cols], -1f, 1f);
        var forPlayerOne = toMove == 1 ? (mover + 1) / 2 : (1 - mover) / 2;
        return (priors, _useValue ? forPlayerOne : double.NaN);
    }
}

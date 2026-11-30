namespace PoMiniGames.Client.Features.BoardAi;

/// <summary>
/// A generated opening book: Zobrist position key to one best cell. Built offline by the skipped
/// generator in PoMiniGames.Unit (deep search along the best and plausible replies), shipped as a
/// small base64 record list (8-byte little-endian key + 1-byte cell). Positions match directly or
/// through left-right mirroring, like the hand-written book.
/// </summary>
public sealed class GridOpeningBook
{
    public const int RecordBytes = 9;

    private readonly Dictionary<ulong, byte> _moves;

    public GridOpeningBook(IEnumerable<KeyValuePair<ulong, byte>> entries)
    {
        _moves = new Dictionary<ulong, byte>();
        foreach (var e in entries) _moves[e.Key] = e.Value;
    }

    public int Count => _moves.Count;

    public IReadOnlyDictionary<ulong, byte> Entries => _moves;

    public static GridOpeningBook FromBase64(string data)
    {
        var bytes = Convert.FromBase64String(data);
        var entries = new List<KeyValuePair<ulong, byte>>(bytes.Length / RecordBytes);
        for (int i = 0; i + RecordBytes <= bytes.Length; i += RecordBytes)
        {
            entries.Add(new(BitConverter.ToUInt64(bytes, i), bytes[i + 8]));
        }
        return new GridOpeningBook(entries);
    }

    public string ToBase64()
    {
        var bytes = new byte[_moves.Count * RecordBytes];
        int o = 0;
        foreach (var e in _moves.OrderBy(e => e.Key))
        {
            BitConverter.TryWriteBytes(bytes.AsSpan(o), e.Key);
            bytes[o + 8] = e.Value;
            o += RecordBytes;
        }
        return Convert.ToBase64String(bytes);
    }

    public bool Contains(GridPosition pos) => _moves.ContainsKey(pos.Hash) || _moves.ContainsKey(pos.MirrorHash());

    public void Add(GridPosition pos, int cell) => _moves[pos.Hash] = (byte)cell;

    /// <summary>The book cell for <paramref name="pos"/>, or false. The cell is only returned if it is a legal move.</summary>
    public bool TryGet(GridPosition pos, out int cell)
    {
        cell = -1;
        int found;
        if (_moves.TryGetValue(pos.Hash, out var direct)) found = direct;
        else if (_moves.TryGetValue(pos.MirrorHash(), out var mirrored)) found = pos.Geometry.MirrorCell[mirrored];
        else return false;

        var buf = new int[pos.Geometry.Total];
        var n = pos.GenMoves(buf);
        for (int i = 0; i < n; i++)
        {
            if (buf[i] != found) continue;
            cell = found;
            return true;
        }
        return false;
    }
}

using System.Collections.Concurrent;

namespace PoMiniGames.Infrastructure;

/// <summary>
/// Bounded-capacity, TTL-enforced concurrent cache for server-side in-memory lookups on the F1
/// plan's 1 GB RAM ceiling. Evicts expired entries first and sheds oldest entries when full so
/// arbitrary key cardinality cannot cause unbounded memory growth.
/// </summary>
public sealed class BoundedTtlCache<TKey, TValue> where TKey : notnull
{
    private readonly ConcurrentDictionary<TKey, Entry> _entries;
    private readonly int _maxEntries;
    private readonly TimeSpan _ttl;
    private readonly TimeProvider _clock;

    public BoundedTtlCache(
        int maxEntries,
        TimeSpan ttl,
        IEqualityComparer<TKey>? comparer = null,
        TimeProvider? clock = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maxEntries, 1);
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(ttl, TimeSpan.Zero);
        _maxEntries = maxEntries;
        _ttl = ttl;
        _clock = clock ?? TimeProvider.System;
        _entries = comparer is null
            ? new ConcurrentDictionary<TKey, Entry>()
            : new ConcurrentDictionary<TKey, Entry>(comparer);
    }

    public int Count => _entries.Count;

    public bool TryGet(TKey key, out TValue value)
    {
        if (_entries.TryGetValue(key, out var entry))
        {
            if (_clock.GetUtcNow() - entry.StoredAtUtc < _ttl)
            {
                value = entry.Value;
                return true;
            }

            _entries.TryRemove(new KeyValuePair<TKey, Entry>(key, entry));
        }

        value = default!;
        return false;
    }

    public void Set(TKey key, TValue value)
    {
        var now = _clock.GetUtcNow();
        _entries[key] = new Entry(now, value);
        if (_entries.Count > _maxEntries)
        {
            Prune(now);
        }
    }

    public void Clear() => _entries.Clear();

    private void Prune(DateTimeOffset now)
    {
        foreach (var pair in _entries)
        {
            if (now - pair.Value.StoredAtUtc >= _ttl)
            {
                _entries.TryRemove(pair);
            }
        }

        if (_entries.Count <= _maxEntries) return;

        // Trim oldest 25% over the cap to avoid thrashing on every write.
        var toDrop = Math.Max(1, _entries.Count - _maxEntries + (_maxEntries / 4));
        foreach (var pair in _entries.OrderBy(static kv => kv.Value.StoredAtUtc).Take(toDrop))
        {
            _entries.TryRemove(pair);
        }
    }

    private readonly record struct Entry(DateTimeOffset StoredAtUtc, TValue Value);
}

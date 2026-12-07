using System.Collections.Concurrent;
using System.Linq.Expressions;
using System.Text.RegularExpressions;
using Azure;
using Azure.Core;
using Azure.Data.Tables;
using Azure.Data.Tables.Models;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;

namespace PoMiniGames.Infrastructure.Storage;

/// <summary>
/// Hermetic in-memory <see cref="TableServiceClient"/> used ONLY in the <c>Test</c> environment
/// when no real Azure Storage account is configured. Production and Development always connect
/// to real Azure Storage and refuse local emulators.
/// </summary>
internal sealed class TestInMemoryTableServiceClient : TableServiceClient
{
    private readonly ConcurrentDictionary<string, TestInMemoryTableClient> _tables = new(StringComparer.OrdinalIgnoreCase);

    public override TableClient GetTableClient(string tableName) =>
        _tables.GetOrAdd(tableName, name => new TestInMemoryTableClient(name));

    public override Task<Response<TableServiceProperties>> GetPropertiesAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult(Response.FromValue(new TableServiceProperties(), new TestRawResponse(200)));
}

internal sealed partial class TestInMemoryTableClient(string name) : TableClient
{
    private readonly ConcurrentDictionary<(string PartitionKey, string RowKey), ITableEntity> _rows = new();
    private long _etagSeq;

    public override string Name => name;

    public override Response<TableItem> CreateIfNotExists(CancellationToken cancellationToken = default) =>
        Response.FromValue(TableModelFactory.TableItem(name), new TestRawResponse(201));

    public override Task<Response<TableItem>> CreateIfNotExistsAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult(CreateIfNotExists(cancellationToken));

    public override Task<Response<T>> GetEntityAsync<T>(
        string partitionKey,
        string rowKey,
        IEnumerable<string>? select = null,
        CancellationToken cancellationToken = default)
    {
        if (_rows.TryGetValue((partitionKey, rowKey), out var entity) && ConvertEntity<T>(entity) is { } typed)
        {
            return Task.FromResult(Response.FromValue(typed, new TestRawResponse(200)));
        }

        throw new RequestFailedException(404, "ResourceNotFound", "ResourceNotFound", null);
    }

    public override Task<NullableResponse<T>> GetEntityIfExistsAsync<T>(
        string partitionKey,
        string rowKey,
        IEnumerable<string>? select = null,
        CancellationToken cancellationToken = default)
    {
        if (_rows.TryGetValue((partitionKey, rowKey), out var entity) && ConvertEntity<T>(entity) is { } typed)
        {
            return Task.FromResult<NullableResponse<T>>(new TestNullableResponse<T>(typed, new TestRawResponse(200)));
        }

        return Task.FromResult<NullableResponse<T>>(new TestNullableResponse<T>(default, new TestRawResponse(404), hasValue: false));
    }

    public override Task<Response> AddEntityAsync<T>(T entity, CancellationToken cancellationToken = default)
    {
        var key = (entity.PartitionKey, entity.RowKey);
        var copy = CloneEntity(entity, NextETag());
        if (!_rows.TryAdd(key, copy))
        {
            throw new RequestFailedException(409, "EntityAlreadyExists", "EntityAlreadyExists", null);
        }

        return Task.FromResult<Response>(new TestRawResponse(204));
    }

    public override Task<Response> UpdateEntityAsync<T>(
        T entity,
        ETag ifMatch,
        TableUpdateMode mode = TableUpdateMode.Merge,
        CancellationToken cancellationToken = default)
    {
        var key = (entity.PartitionKey, entity.RowKey);
        if (!_rows.TryGetValue(key, out var existing))
        {
            throw new RequestFailedException(404, "ResourceNotFound", "ResourceNotFound", null);
        }

        if (ifMatch != ETag.All && existing.ETag != ifMatch)
        {
            throw new RequestFailedException(412, "UpdateConditionNotSatisfied", "UpdateConditionNotSatisfied", null);
        }

        var next = CloneEntity(entity, NextETag());
        if (mode == TableUpdateMode.Merge && existing is TableEntity existingTe && next is TableEntity nextTe)
        {
            var merged = new TableEntity(existingTe.PartitionKey, existingTe.RowKey)
            {
                ETag = nextTe.ETag,
                Timestamp = DateTimeOffset.UtcNow,
            };
            foreach (var kv in existingTe)
            {
                merged[kv.Key] = kv.Value;
            }

            foreach (var kv in nextTe)
            {
                merged[kv.Key] = kv.Value;
            }

            _rows[key] = merged;
        }
        else
        {
            _rows[key] = next;
        }

        return Task.FromResult<Response>(new TestRawResponse(204));
    }

    public override Task<Response> UpsertEntityAsync<T>(
        T entity,
        TableUpdateMode mode = TableUpdateMode.Merge,
        CancellationToken cancellationToken = default)
    {
        var key = (entity.PartitionKey, entity.RowKey);
        if (_rows.ContainsKey(key))
        {
            return UpdateEntityAsync(entity, ETag.All, mode, cancellationToken);
        }

        _rows[key] = CloneEntity(entity, NextETag());
        return Task.FromResult<Response>(new TestRawResponse(204));
    }

    public override Task<Response> DeleteEntityAsync(
        string partitionKey,
        string rowKey,
        ETag ifMatch = default,
        CancellationToken cancellationToken = default)
    {
        _rows.TryRemove((partitionKey, rowKey), out _);
        return Task.FromResult<Response>(new TestRawResponse(204));
    }

    public override AsyncPageable<T> QueryAsync<T>(
        string? filter = null,
        int? maxPerPage = null,
        IEnumerable<string>? select = null,
        CancellationToken cancellationToken = default)
    {
        var items = _rows.Values
            .Select(ConvertEntity<T>)
            .Where(e => e is not null && MatchesODataFilter(e, filter))
            .Cast<T>()
            .ToList();
        return AsyncPageable<T>.FromPages([Page<T>.FromValues(items, null, new TestRawResponse(200))]);
    }

    public override AsyncPageable<T> QueryAsync<T>(
        Expression<Func<T, bool>> filter,
        int? maxPerPage = null,
        IEnumerable<string>? select = null,
        CancellationToken cancellationToken = default)
    {
        var predicate = filter.Compile();
        var items = _rows.Values
            .Select(ConvertEntity<T>)
            .Where(e => e is not null && predicate(e))
            .Cast<T>()
            .ToList();
        return AsyncPageable<T>.FromPages([Page<T>.FromValues(items, null, new TestRawResponse(200))]);
    }

    private ETag NextETag() => new($"W/\"{Interlocked.Increment(ref _etagSeq)}\"");

    private static ITableEntity CloneEntity<T>(T entity, ETag etag) where T : ITableEntity
    {
        if (entity is TableEntity te)
        {
            var copy = new TableEntity(te.PartitionKey, te.RowKey)
            {
                ETag = etag,
                Timestamp = DateTimeOffset.UtcNow,
            };
            foreach (var kv in te)
            {
                copy[kv.Key] = kv.Value;
            }

            return copy;
        }

        entity.ETag = etag;
        entity.Timestamp = DateTimeOffset.UtcNow;
        return entity;
    }

    private static T? ConvertEntity<T>(ITableEntity entity) where T : class, ITableEntity
    {
        if (entity is T exact)
        {
            return exact is TableEntity te ? (T)(object)CloneEntity(te, te.ETag) : exact;
        }

        if (typeof(T) == typeof(TableEntity))
        {
            var te = new TableEntity(entity.PartitionKey, entity.RowKey)
            {
                ETag = entity.ETag,
                Timestamp = entity.Timestamp,
            };
            foreach (var prop in entity.GetType().GetProperties())
            {
                if (prop.CanRead && prop.Name is not (nameof(ITableEntity.PartitionKey) or nameof(ITableEntity.RowKey) or nameof(ITableEntity.ETag) or nameof(ITableEntity.Timestamp)))
                {
                    te[prop.Name] = prop.GetValue(entity);
                }
            }

            return (T)(object)te;
        }

        return null;
    }

    [GeneratedRegex(@"PartitionKey\s+eq\s+'((?:[^']|'')*)'", RegexOptions.IgnoreCase)]
    private static partial Regex PartitionKeyEqRegex();

    private static bool MatchesODataFilter<T>(T entity, string? filter) where T : ITableEntity
    {
        if (string.IsNullOrWhiteSpace(filter))
        {
            return true;
        }

        var match = PartitionKeyEqRegex().Match(filter);
        if (match.Success)
        {
            var expected = match.Groups[1].Value.Replace("''", "'", StringComparison.Ordinal);
            return string.Equals(entity.PartitionKey, expected, StringComparison.Ordinal);
        }

        return true;
    }
}

/// <summary>
/// Hermetic in-memory <see cref="BlobServiceClient"/> used ONLY in the <c>Test</c> environment
/// when no real Azure Storage account is configured.
/// </summary>
internal sealed class TestInMemoryBlobServiceClient : BlobServiceClient
{
    private readonly ConcurrentDictionary<string, TestInMemoryBlobContainerClient> _containers = new(StringComparer.OrdinalIgnoreCase);

    public override BlobContainerClient GetBlobContainerClient(string blobContainerName) =>
        _containers.GetOrAdd(blobContainerName, name => new TestInMemoryBlobContainerClient(name));

    public override Task<Response<BlobServiceProperties>> GetPropertiesAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult(Response.FromValue(new BlobServiceProperties(), new TestRawResponse(200)));
}

internal sealed class TestInMemoryBlobContainerClient(string name) : BlobContainerClient
{
    private readonly ConcurrentDictionary<string, byte[]> _blobs = new(StringComparer.Ordinal);

    public override string Name => name;

    public override Task<Response<BlobContainerInfo>> CreateIfNotExistsAsync(
        PublicAccessType publicAccessType = PublicAccessType.None,
        IDictionary<string, string>? metadata = null,
        BlobContainerEncryptionScopeOptions? encryptionScopeOptions = null,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(Response.FromValue(
            BlobsModelFactory.BlobContainerInfo(new ETag("\"1\""), DateTimeOffset.UtcNow),
            new TestRawResponse(201)));

    public override BlobClient GetBlobClient(string blobName) => new TestInMemoryBlobClient(blobName, _blobs);
}

internal sealed class TestInMemoryBlobClient(string blobName, ConcurrentDictionary<string, byte[]> store) : BlobClient
{
    public override string Name => blobName;

    public override Task<Response<BlobContentInfo>> UploadAsync(
        BinaryData content,
        bool overwrite = false,
        CancellationToken cancellationToken = default)
    {
        if (!overwrite && store.ContainsKey(blobName))
        {
            throw new RequestFailedException(409, "BlobAlreadyExists", "BlobAlreadyExists", null);
        }

        store[blobName] = content.ToArray();
        return Task.FromResult(Response.FromValue(
            BlobsModelFactory.BlobContentInfo(new ETag("\"1\""), DateTimeOffset.UtcNow, [], null, 0),
            new TestRawResponse(201)));
    }

    public override Task<Response<BlobContentInfo>> UploadAsync(
        BinaryData content,
        BlobUploadOptions options,
        CancellationToken cancellationToken = default)
    {
        store[blobName] = content.ToArray();
        return Task.FromResult(Response.FromValue(
            BlobsModelFactory.BlobContentInfo(new ETag("\"1\""), DateTimeOffset.UtcNow, [], null, 0),
            new TestRawResponse(201)));
    }

    public override async Task<Response<BlobContentInfo>> UploadAsync(
        Stream content,
        bool overwrite = false,
        CancellationToken cancellationToken = default)
    {
        using var ms = new MemoryStream();
        await content.CopyToAsync(ms, cancellationToken);
        return await UploadAsync(BinaryData.FromBytes(ms.ToArray()), overwrite, cancellationToken);
    }

    public override Task<Response<BlobDownloadResult>> DownloadContentAsync(CancellationToken cancellationToken = default)
    {
        if (!store.TryGetValue(blobName, out var bytes))
        {
            throw new RequestFailedException(404, "BlobNotFound", "BlobNotFound", null);
        }

        return Task.FromResult(Response.FromValue(
            BlobsModelFactory.BlobDownloadResult(BinaryData.FromBytes(bytes)),
            new TestRawResponse(200)));
    }

    public override Task<Response<bool>> DeleteIfExistsAsync(
        DeleteSnapshotsOption snapshotsOption = DeleteSnapshotsOption.None,
        BlobRequestConditions? conditions = null,
        CancellationToken cancellationToken = default) =>
        Task.FromResult(Response.FromValue(store.TryRemove(blobName, out _), new TestRawResponse(202)));
}

internal sealed class TestNullableResponse<T>(T? value, Response raw, bool hasValue = true) : NullableResponse<T>
{
    public override bool HasValue => hasValue;
    public override T Value => hasValue ? value! : throw new InvalidOperationException("Response has no value.");
    public override Response GetRawResponse() => raw;
}

internal sealed class TestRawResponse(int status) : Response
{
    public override int Status => status;
    public override string ReasonPhrase => status.ToString(System.Globalization.CultureInfo.InvariantCulture);
    public override Stream? ContentStream { get; set; }
    public override string ClientRequestId { get; set; } = string.Empty;
    public override void Dispose() { }
    protected override bool ContainsHeader(string name) => false;
    protected override IEnumerable<HttpHeader> EnumerateHeaders() => [];
    protected override bool TryGetHeader(string name, out string value)
    {
        value = string.Empty;
        return false;
    }

    protected override bool TryGetHeaderValues(string name, out IEnumerable<string> values)
    {
        values = [];
        return false;
    }
}

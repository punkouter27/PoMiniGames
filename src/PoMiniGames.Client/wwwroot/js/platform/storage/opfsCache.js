// Data & Asset Pipelines #20: Origin Private File System (OPFS) + streaming
// DEFLATE/GZIP binary asset & deterministic replay cache with LRU eviction
// and automatic in-memory fallback (for headless tests / restricted contexts).
// Protects Azure F1 egress by caching house.ksplat/court.ksplat locally across sessions.

async function compressBytes(bytes) {
    if (typeof CompressionStream === 'undefined') return { bytes, compressed: false };
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const chunks = [];
    const reader = cs.readable.getReader();
    let total = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
    }
    return { bytes: out, compressed: true };
}

async function decompressBytes(bytes) {
    if (typeof DecompressionStream === 'undefined') return bytes;
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const chunks = [];
    const reader = ds.readable.getReader();
    let total = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
    }
    return out;
}

function sanitizeKey(key) {
    return String(key).replace(/[^a-zA-Z0-9._-]/g, '_');
}

export class OpfsAssetCache {
    constructor(options = {}) {
        this.namespace = options.namespace ?? 'pominigames-cache';
        this.maxBytes = options.maxBytes ?? 150 * 1024 * 1024; // 150 MB default budget
        this.enableCompression = options.enableCompression ?? true;
        this.memoryStore = new Map(); // fallback & index mirror
        this.lruOrder = [];
        this.totalBytes = 0;
        this.rootDir = null;
        this.backend = 'memory';
    }

    async init() {
        if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function') {
            try {
                const root = await navigator.storage.getDirectory();
                this.rootDir = await root.getDirectoryHandle(this.namespace, { create: true });
                this.backend = 'opfs';
                return this.backend;
            } catch {
                this.rootDir = null;
                this.backend = 'memory';
            }
        }
        return this.backend;
    }

    async put(key, data, options = {}) {
        const safeKey = sanitizeKey(key);
        const raw = data instanceof Uint8Array
            ? data
            : data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data));

        const useComp = (options.compress ?? this.enableCompression) && raw.byteLength >= 128;
        const payload = useComp ? await compressBytes(raw) : { bytes: raw, compressed: false };

        if (this.memoryStore.has(safeKey)) {
            this.totalBytes -= this.memoryStore.get(safeKey).size;
            this.#touchLru(safeKey, true);
        }

        while (this.totalBytes + payload.bytes.byteLength > this.maxBytes && this.lruOrder.length > 0) {
            const oldest = this.lruOrder.shift();
            await this.delete(oldest);
        }

        if (this.rootDir) {
            const fh = await this.rootDir.getFileHandle(safeKey, { create: true });
            const writable = await fh.createWritable();
            await writable.write(payload.bytes);
            await writable.close();
            this.memoryStore.set(safeKey, { size: payload.bytes.byteLength, compressed: payload.compressed, data: null });
        } else {
            this.memoryStore.set(safeKey, { size: payload.bytes.byteLength, compressed: payload.compressed, data: payload.bytes });
        }

        this.totalBytes += payload.bytes.byteLength;
        this.#touchLru(safeKey, false);
        return { key: safeKey, storedBytes: payload.bytes.byteLength, rawBytes: raw.byteLength, compressed: payload.compressed };
    }

    async get(key) {
        const safeKey = sanitizeKey(key);
        const meta = this.memoryStore.get(safeKey);
        if (!meta) return null;
        this.#touchLru(safeKey, false);

        let bytes = meta.data;
        if (!bytes && this.rootDir) {
            try {
                const fh = await this.rootDir.getFileHandle(safeKey);
                const file = await fh.getFile();
                bytes = new Uint8Array(await file.arrayBuffer());
            } catch {
                return null;
            }
        }
        if (!bytes) return null;
        return meta.compressed ? await decompressBytes(bytes) : bytes;
    }

    async getJson(key) {
        const bytes = await this.get(key);
        if (!bytes) return null;
        return JSON.parse(new TextDecoder().decode(bytes));
    }

    async delete(key) {
        const safeKey = sanitizeKey(key);
        const meta = this.memoryStore.get(safeKey);
        if (meta) {
            this.totalBytes -= meta.size;
            this.memoryStore.delete(safeKey);
        }
        const idx = this.lruOrder.indexOf(safeKey);
        if (idx >= 0) this.lruOrder.splice(idx, 1);
        if (this.rootDir) {
            try {
                await this.rootDir.removeEntry(safeKey);
            } catch {
                // Entry may already be removed
            }
        }
        return Boolean(meta);
    }

    #touchLru(safeKey, removeOnly) {
        const idx = this.lruOrder.indexOf(safeKey);
        if (idx >= 0) this.lruOrder.splice(idx, 1);
        if (!removeOnly) this.lruOrder.push(safeKey);
    }
}

// Local AI/ML Inference #17: Client-side semantic & fuzzy answer matcher
// for PoCoupleQuiz free-text matching (zero server calls).
// Supports opt-in quantized MiniLM embeddings via the existing `transformers`
// import-map entry, with a fast, deterministic local lexical/trigram/synonym
// cosine fallback that works immediately offline.

const STOP_WORDS = new Set([
    'a', 'an', 'the', 'in', 'on', 'at', 'to', 'of', 'for', 'with', 'our', 'my',
    'we', 'us', 'is', 'was', 'were', 'it', 'that', 'this', 'and', 'or', 'but',
]);

// Compact domain-relevant synonym canonicalization table for couples quiz answers
const SYNONYM_MAP = Object.freeze({
    vacation: 'trip',
    holiday: 'trip',
    getaway: 'trip',
    italy: 'rome',
    spaghetti: 'pasta',
    noodles: 'pasta',
    dinner: 'restaurant',
    supper: 'restaurant',
    movie: 'film',
    cinema: 'film',
    puppy: 'dog',
    doggo: 'dog',
    kitty: 'cat',
    kitten: 'cat',
    house: 'home',
    apartment: 'home',
    couch: 'sofa',
    beach: 'ocean',
    sea: 'ocean',
    coffee: 'cafe',
    latte: 'cafe',
    espresso: 'cafe',
    wedding: 'anniversary',
    bday: 'birthday',
});

function normalizeTokens(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 0 && !STOP_WORDS.has(w))
        .map((w) => SYNONYM_MAP[w] ?? w);
}

function buildFeatureVector(text) {
    const tokens = normalizeTokens(text);
    const vec = new Map();
    for (const tok of tokens) {
        vec.set(`w:${tok}`, (vec.get(`w:${tok}`) ?? 0) + 2.0);
        const padded = `^${tok}$`;
        for (let i = 0; i <= padded.length - 3; i++) {
            const tri = `t:${padded.slice(i, i + 3)}`;
            vec.set(tri, (vec.get(tri) ?? 0) + 0.65);
        }
    }
    return vec;
}

export function sparseCosineSimilarity(vecA, vecB) {
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (const [k, v] of vecA) {
        magA += v * v;
        const bv = vecB.get(k);
        if (bv !== undefined) dot += v * bv;
    }
    for (const v of vecB.values()) magB += v * v;
    if (magA === 0 || magB === 0) return 0;
    return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function denseCosineSimilarity(a, b) {
    const n = Math.min(a.length, b.length);
    let dot = 0; let magA = 0; let magB = 0;
    for (let i = 0; i < n; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }
    if (magA === 0 || magB === 0) return 0;
    return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

/**
 * Matches two free-text answers locally. Uses an opt-in Transformers.js
 * feature-extraction pipeline when enabled, or instant local trigram+synonym
 * cosine similarity otherwise.
 */
export class SemanticMatcher {
    constructor(options = {}) {
        this.threshold = options.threshold ?? 0.58;
        this.modelId = options.modelId ?? 'Xenova/all-MiniLM-L6-v2';
        this.embedder = options.embedder ?? null;
        this.embeddingCache = new Map();
    }

    /**
     * Opt-in loader for the browser-side Transformers.js MiniLM embedding model.
     */
    async enableTransformersModel(transformersModule = null) {
        const mod = transformersModule ?? await import('transformers');
        if (mod && typeof mod.pipeline === 'function') {
            this.embedder = await mod.pipeline('feature-extraction', this.modelId, { quantized: true });
            return true;
        }
        return false;
    }

    async embed(text) {
        const key = String(text ?? '').trim().toLowerCase();
        if (this.embeddingCache.has(key)) return this.embeddingCache.get(key);
        if (!this.embedder) return null;
        const out = await this.embedder(key, { pooling: 'mean', normalize: true });
        const vec = out?.data ? Float32Array.from(out.data) : null;
        if (vec) this.embeddingCache.set(key, vec);
        return vec;
    }

    /**
     * Evaluates similarity between playerA and playerB answers.
     * @returns {Promise<{score:number, matched:boolean, mode:'embeddings'|'lexical-fuzzy'}>}
     */
    async compare(answerA, answerB) {
        const aClean = String(answerA ?? '').trim().toLowerCase();
        const bClean = String(answerB ?? '').trim().toLowerCase();
        if (!aClean || !bClean) {
            return { score: 0, matched: false, mode: this.embedder ? 'embeddings' : 'lexical-fuzzy' };
        }
        if (aClean === bClean) {
            return { score: 1, matched: true, mode: this.embedder ? 'embeddings' : 'lexical-fuzzy' };
        }

        if (this.embedder) {
            const [ea, eb] = await Promise.all([this.embed(aClean), this.embed(bClean)]);
            if (ea && eb) {
                const score = denseCosineSimilarity(ea, eb);
                return { score, matched: score >= this.threshold, mode: 'embeddings' };
            }
        }

        const score = sparseCosineSimilarity(buildFeatureVector(aClean), buildFeatureVector(bClean));
        return { score, matched: score >= this.threshold, mode: 'lexical-fuzzy' };
    }
}

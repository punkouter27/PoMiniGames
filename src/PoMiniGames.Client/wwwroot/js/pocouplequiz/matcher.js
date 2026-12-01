// pocouplequiz/matcher.js — Client-side semantic & fuzzy free-text answer matcher
// for PoCoupleQuiz (runs locally in the browser; no server AI calls).

import { SemanticMatcher } from '../platform/ai/semanticMatcher.js';

const _matcher = new SemanticMatcher({ threshold: 0.56 });

/**
 * Compares two free-text couple answers locally using trigram+synonym cosine similarity
 * (or opt-in Transformers.js MiniLM embeddings once enabled).
 */
export async function compareCoupleAnswers(kingAnswer, guessAnswer) {
    return _matcher.compare(kingAnswer, guessAnswer);
}

/** Opt-in loader to enable local quantized MiniLM embeddings in the browser. */
export async function enableCoupleEmbeddings() {
    return _matcher.enableTransformersModel();
}

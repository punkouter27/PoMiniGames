// PoBrawl Section 5C: Dynamic Roster Grid UI Manifest & Slot State Engine (3 Deliverables)
// 7. Validates agent/entity configuration manifests dynamically.
// 8. Produces distinct, accessible empty-slot states (Unassigned, Locked, Loading)
//    with fixed slot geometry for zero layout shift on population.
// 9. Attaches live agent metadata (Elo badge, status, archetype, loadValidation).

export const EMPTY_SLOT_STATES = Object.freeze({
    UNASSIGNED: 'Unassigned',
    LOCKED: 'Locked',
    LOADING: 'Loading',
});

export const VALID_ARCHETYPES = Object.freeze(['brawler', 'counter', 'pressure', 'opportunist', 'balanced']);

/**
 * Deliverable 7: Validates an agent/entity roster manifest before rendering.
 */
export function validateRosterManifest(manifest) {
    const errors = [];
    if (!manifest || !Array.isArray(manifest.agents)) {
        return { valid: false, errors: ['Manifest must include an agents array'], agents: [] };
    }
    const seen = new Set();
    const validAgents = [];
    for (let i = 0; i < manifest.agents.length; i++) {
        const a = manifest.agents[i];
        if (!a || typeof a.id !== 'string' || !a.id.trim()) {
            errors.push(`Agent at index ${i} missing valid id`);
            continue;
        }
        if (seen.has(a.id)) {
            errors.push(`Duplicate agent id: ${a.id}`);
            continue;
        }
        seen.add(a.id);
        const archetype = VALID_ARCHETYPES.includes(a.archetype) ? a.archetype : 'balanced';
        const elo = Number.isFinite(Number(a.elo)) ? Math.round(Number(a.elo)) : 1200;
        const loadState = a.loadState === 'error' ? 'error' : a.loadState === 'loading' ? 'loading' : 'ready';
        validAgents.push({
            id: a.id,
            name: String(a.name || a.id),
            elo,
            status: String(a.status || 'Ready'),
            archetype,
            loadValidation: loadState,
        });
    }
    return { valid: errors.length === 0, errors, agents: validAgents };
}

/**
 * Deliverables 8 & 9: Builds a fixed-count responsive roster slot model with
 * occupied metadata badges and accessible empty-slot states (Unassigned, Locked, Loading).
 */
export function buildRosterSlots(manifest, options = {}) {
    const totalSlots = Math.max(1, options.totalSlots ?? 8);
    const defaultEmpty = Object.values(EMPTY_SLOT_STATES).includes(options.defaultEmptyState)
        ? options.defaultEmptyState
        : EMPTY_SLOT_STATES.UNASSIGNED;
    const lockedSlotIndices = new Set(options.lockedSlotIndices ?? []);
    const loadingSlotIndices = new Set(options.loadingSlotIndices ?? []);

    const validated = validateRosterManifest(manifest);
    const slots = [];

    for (let i = 0; i < totalSlots; i++) {
        const agent = validated.agents[i] ?? null;
        if (agent) {
            slots.push({
                index: i,
                occupied: true,
                state: 'Occupied',
                agent,
                metadata: {
                    eloBadge: `${agent.elo} Elo`,
                    status: agent.status,
                    archetype: agent.archetype,
                    loadValidation: agent.loadValidation,
                },
                ariaLabel: `${agent.name}, ${agent.elo} Elo, ${agent.archetype}, ${agent.status}`,
            });
        } else {
            const state = loadingSlotIndices.has(i)
                ? EMPTY_SLOT_STATES.LOADING
                : lockedSlotIndices.has(i)
                    ? EMPTY_SLOT_STATES.LOCKED
                    : defaultEmpty;
            slots.push({
                index: i,
                occupied: false,
                state,
                agent: null,
                metadata: null,
                ariaLabel: `Slot ${i + 1}: ${state}`,
            });
        }
    }

    return { slots, valid: validated.valid, errors: validated.errors };
}

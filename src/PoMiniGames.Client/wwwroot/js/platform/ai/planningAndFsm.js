// Section 3C: Goal Planning & Modular FSM/BT Switching (Items 7–9)
// Per-frame main-thread caps: #7 <= 45 us, #8 <= 90 us, #9 <= 30 us.

export const PLANNING_CAPS_US = Object.freeze({
    hierarchicalFsm: 45,
    boundedGoap: 90,
    policySwitcher: 30,
});

/**
 * Item 7: Hierarchical Finite-State Machine (HFSM) with guarded transitions & cooldowns.
 */
export class HierarchicalFsm {
    constructor(initialState = 'HoldLine', transitionCooldownSec = 0.35) {
        this.state = initialState;
        this.subState = 'Ready';
        this.cooldownSec = transitionCooldownSec;
        this.lastTransitionSec = -Infinity;
        this.transitions = [];
    }

    addTransition(from, to, guardFn, subState = 'Active') {
        this.transitions.push({ from, to, guardFn, subState });
    }

    update(context, nowSec = 0) {
        if (nowSec - this.lastTransitionSec < this.cooldownSec) {
            return { state: this.state, subState: this.subState, changed: false };
        }
        for (const t of this.transitions) {
            if ((t.from === '*' || t.from === this.state) && t.to !== this.state && t.guardFn(context)) {
                this.state = t.to;
                this.subState = t.subState;
                this.lastTransitionSec = nowSec;
                return { state: this.state, subState: this.subState, changed: true };
            }
        }
        return { state: this.state, subState: this.subState, changed: false };
    }
}

/**
 * Item 8: Bounded 4-ply GOAP planner over compact bitmask world states (max 16 node expansions).
 */
export class BoundedGoapPlanner {
    constructor(actions = [], options = {}) {
        this.actions = actions; // [{ id, preMask, addMask, delMask, cost }]
        this.maxDepth = options.maxDepth ?? 4;
        this.maxExpansions = options.maxExpansions ?? 16;
        this.defaultAction = options.defaultAction ?? 'harvest_default';
    }

    plan(startMask, goalMask) {
        if ((startMask & goalMask) === goalMask) {
            return { plan: [], cost: 0, expanded: 0, fallback: false };
        }
        const open = [{ mask: startMask, cost: 0, path: [] }];
        const visited = new Set([startMask]);
        let expanded = 0;

        while (open.length > 0 && expanded < this.maxExpansions) {
            open.sort((a, b) => a.cost - b.cost);
            const cur = open.shift();
            expanded++;

            if ((cur.mask & goalMask) === goalMask) {
                return { plan: cur.path, cost: cur.cost, expanded, fallback: false };
            }
            if (cur.path.length >= this.maxDepth) continue;

            for (const act of this.actions) {
                if ((cur.mask & act.preMask) !== act.preMask) continue;
                const nextMask = (cur.mask | act.addMask) & ~(act.delMask ?? 0);
                if (visited.has(nextMask)) continue;
                visited.add(nextMask);
                open.push({
                    mask: nextMask,
                    cost: cur.cost + (act.cost ?? 1),
                    path: [...cur.path, act.id],
                });
            }
        }
        return { plan: [this.defaultAction], cost: 1, expanded, fallback: true };
    }
}

/**
 * Item 9: Modular policy & stance switcher behind a uniform selectAction(obs, constraints) API.
 */
export class ModularPolicySwitcher {
    constructor() {
        this.policies = new Map();
        this.activeName = null;
    }

    register(name, policyFn) {
        this.policies.set(name, policyFn);
        if (!this.activeName) this.activeName = name;
    }

    switchTo(name) {
        if (!this.policies.has(name)) return false;
        this.activeName = name;
        return true;
    }

    selectAction(obs, constraints = {}) {
        const fn = this.policies.get(this.activeName);
        if (!fn) throw new Error(`ModularPolicySwitcher: unknown policy "${this.activeName}"`);
        const raw = fn(obs, constraints);
        // Hard physical bounds enforcement after every policy output
        if (raw && typeof raw.steer === 'number') {
            raw.steer = Math.max(-1, Math.min(1, Number.isFinite(raw.steer) ? raw.steer : 0));
        }
        if (raw && typeof raw.throttle === 'number') {
            raw.throttle = Math.max(0, Math.min(1, Number.isFinite(raw.throttle) ? raw.throttle : 0));
        }
        return { policy: this.activeName, action: raw };
    }
}

// Sand Playground — 10-world 3-star challenge progression pack
// Split out of sand-playground-engine.js; pure data/helpers, no engine state.

import { WATER, CONCRETE, SAND } from './sand-playground-constants.js';

export const CHALLENGES = {
    drain: {
        name: 'Drain the reservoir',
        hint: 'TNT only. Breach the lake bed into the tunnels below.',
        world: 'classic', tools: ['tnt'], tnt: 3, parStars: [1, 2, 3],
        rects: [[232, 195, 257, 90]], mat: WATER, want: 'empty', frac: 0.2,
    },
    bridge: {
        name: 'Bring down the bridges',
        hint: 'Two bombs, two bridges.',
        world: 'canyon', tools: ['tnt'], tnt: 2, parStars: [1, 2, 2],
        rects: [[207, 326, 76, 18], [517, 326, 76, 18]], mat: CONCRETE, want: 'empty', frac: 0.08,
    },
    flood: {
        name: 'Flood the bunker',
        hint: 'Vacuum only. Dig the lake a way down the hill.',
        world: 'bunker', tools: ['dig'], tnt: 0, parStars: [15, 25, 40],
        rects: [[566, 171, 108, 50]], mat: WATER, want: 'fill', frac: 0.6,
    },
    breachDam: {
        name: 'Breach the valley dam',
        hint: 'Crack the concrete dam wall and wash the valley floor.',
        world: 'dam', tools: ['tnt', 'dig'], tnt: 3, parStars: [1, 2, 3],
        rects: [[121, 195, 318, 205]], mat: WATER, want: 'empty', frac: 0.35,
    },
    toppleTower: {
        name: 'Topple the 5-storey tower',
        hint: 'Undercut the base columns to collapse the upper floors.',
        world: 'tower', tools: ['tnt'], tnt: 3, parStars: [1, 2, 3],
        rects: [[320, 310, 165, 170]], mat: CONCRETE, want: 'empty', frac: 0.25,
    },
    oasisFill: {
        name: 'Fill the desert oasis',
        hint: 'Carve the dunes and pour water to raise the central basin.',
        world: 'dunes', tools: ['water', 'dig'], tnt: 0, parStars: [15, 28, 45],
        rects: [[260, 190, 280, 90]], mat: WATER, want: 'fill', frac: 0.45,
    },
    clearCaverns: {
        name: 'Collapse the caverns',
        hint: 'Shatter the sealed chambers to drain the underground pockets.',
        world: 'caverns', tools: ['tnt', 'dig'], tnt: 4, parStars: [2, 3, 4],
        rects: [[140, 80, 520, 210]], mat: WATER, want: 'empty', frac: 0.25,
    },
    spillwayCut: {
        name: 'Carve the rain spillway',
        hint: 'Channel water down the terraced slope into the catch basin.',
        world: 'erosion', tools: ['dig', 'water'], tnt: 0, parStars: [18, 30, 48],
        rects: [[585, 145, 110, 55]], mat: WATER, want: 'fill', frac: 0.55,
    },
    tapAquifer: {
        name: 'Tap the artesian aquifer',
        hint: 'Blast through the deep concrete seal to release the aquifer.',
        world: 'aquifer', tools: ['tnt'], tnt: 2, parStars: [1, 2, 2],
        rects: [[240, 168, 260, 24]], mat: CONCRETE, want: 'empty', frac: 0.45,
    },
    buryChamber: {
        name: 'Seal the thermal basin',
        hint: 'Drop sand across the open chamber to blanket the basin.',
        world: 'convection', tools: ['sand', 'dig'], tnt: 0, parStars: [16, 28, 45],
        rects: [[245, 225, 310, 90]], mat: SAND, want: 'fill', frac: 0.45,
    },
};

export const BEST_KEY = id => `pominigames:sandplayground:best.${id}`;

/** Compute 1–3 star rating from elapsed seconds or bombs used against parStars. */
export function starsForChallenge(id, metric) {
    const def = CHALLENGES[id];
    if (!def || !Array.isArray(def.parStars)) return 1;
    if (metric <= def.parStars[0]) return 3;
    if (metric <= def.parStars[1]) return 2;
    return 1;
}

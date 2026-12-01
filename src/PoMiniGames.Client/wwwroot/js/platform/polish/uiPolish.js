// Section 2A: UI/UX & Micro-Interactions Runtime Controller (Items 1–10)
// Strictly GPU-composited (transform / opacity / CSS custom properties only).
// Zero layout-thrashing DOM reads (getBoundingClientRect / offset*) inside animation loops.

export class HudAutoRecedeController {
    constructor(element, idleMs = 2500) {
        this.element = element;
        this.idleMs = idleMs;
        this.receded = false;
        this.lastActivityMs = 0;
    }

    noteActivity(nowMs) {
        this.lastActivityMs = nowMs;
        if (this.receded) {
            this.receded = false;
            this.element?.setAttribute?.('data-hud-receded', 'false');
        }
    }

    tick(nowMs) {
        if (!this.receded && nowMs - this.lastActivityMs >= this.idleMs) {
            this.receded = true;
            this.element?.setAttribute?.('data-hud-receded', 'true');
        }
        return this.receded;
    }
}

/**
 * Item 2: Updates a tabular-nums counter and triggers a GPU scale pulse on milestone changes.
 */
export function updateTelemetryCounter(el, formattedValue, isMilestone = false) {
    if (!el) return { value: formattedValue, pulsed: false };
    if (el.textContent !== formattedValue) {
        el.textContent = formattedValue;
    }
    if (isMilestone) {
        el.setAttribute?.('data-pulse', 'true');
        return { value: formattedValue, pulsed: true };
    }
    el.setAttribute?.('data-pulse', 'false');
    return { value: formattedValue, pulsed: false };
}

/**
 * Item 4: Updates standings tower slots purely via `--po-rank` CSS custom properties
 * (GPU translate3d FLIP without DOM reordering or layout reads).
 */
export class StandingsTowerAnimator {
    constructor(rowHeightPx = 32) {
        this.rowHeightPx = rowHeightPx;
        this.previousRanks = new Map();
    }

    update(orderedEntries) {
        const deltas = [];
        for (let rank = 0; rank < orderedEntries.length; rank++) {
            const entry = orderedEntries[rank];
            const prev = this.previousRanks.get(entry.id);
            const delta = prev === undefined ? 0 : prev - rank; // positive = moved up
            this.previousRanks.set(entry.id, rank);
            if (entry.element?.style) {
                entry.element.style.setProperty('--po-rank', String(rank));
                entry.element.style.setProperty('--po-row-h', `${this.rowHeightPx}px`);
            }
            if (entry.deltaElement) {
                entry.deltaElement.textContent = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : '';
                entry.deltaElement.setAttribute?.('data-visible', delta !== 0 ? 'true' : 'false');
            }
            deltas.push({ id: entry.id, rank, delta });
        }
        return deltas;
    }
}

/**
 * Item 8: Focus glider positioned purely from cached grid cell dimensions (zero layout reads).
 */
export class GridFocusGlider {
    constructor(options = {}) {
        this.cols = options.cols ?? 4;
        this.cellWidth = options.cellWidth ?? 96;
        this.cellHeight = options.cellHeight ?? 96;
        this.gap = options.gap ?? 8;
        this.gliderEl = options.element ?? null;
        this.activeIndex = -1;
    }

    moveToIndex(index) {
        this.activeIndex = Math.max(0, index);
        const col = this.activeIndex % this.cols;
        const row = Math.floor(this.activeIndex / this.cols);
        const x = col * (this.cellWidth + this.gap);
        const y = row * (this.cellHeight + this.gap);
        if (this.gliderEl?.style) {
            this.gliderEl.style.setProperty('--po-gx', `${x}px`);
            this.gliderEl.style.setProperty('--po-gy', `${y}px`);
            this.gliderEl.setAttribute?.('data-active', 'true');
        }
        return { x, y, col, row };
    }
}

/**
 * Item 9: GPU scaleX progress bar updater for SignalR grace timers & lobby countdowns.
 */
export function setGpuProgressBar(barEl, ratio) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    if (barEl?.style) {
        barEl.style.setProperty('--po-progress', clamped.toFixed(4));
    }
    return clamped;
}

/**
 * Item 10: Throttled 10 Hz frame-budget & sparkline telemetry renderer.
 */
export class TelemetrySparklineRenderer {
    constructor(maxSamples = 60, throttleMs = 100) {
        this.maxSamples = maxSamples;
        this.throttleMs = throttleMs;
        this.samples = [];
        this.lastDrawMs = -Infinity;
    }

    push(value, nowMs = 0) {
        this.samples.push(Number(value) || 0);
        if (this.samples.length > this.maxSamples) this.samples.shift();
        if (nowMs - this.lastDrawMs < this.throttleMs) return false;
        this.lastDrawMs = nowMs;
        return true;
    }

    drawToCanvas(ctx, width, height, strokeStyle = '#38bdf8') {
        if (!ctx || this.samples.length < 2) return false;
        ctx.clearRect(0, 0, width, height);
        const maxVal = Math.max(1e-3, ...this.samples);
        ctx.beginPath();
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 1.5;
        for (let i = 0; i < this.samples.length; i++) {
            const x = (i / (this.samples.length - 1)) * width;
            const y = height - (this.samples[i] / maxVal) * (height - 2) - 1;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
        return true;
    }

    setBudgetBarFill(barFillEl, frameMs, budgetMs = 16.67) {
        const fill = Math.max(0, Math.min(1, frameMs / Math.max(0.1, budgetMs)));
        if (barFillEl?.style) {
            barFillEl.style.setProperty('--po-fill', fill.toFixed(4));
        }
        return fill;
    }
}

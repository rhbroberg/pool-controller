import { errorMessageOf } from './types.js';
// Temperature, air and heating history for one body of water. Each graph resolution keeps its
// own fetched windows, so zooming in asks only for the finer readings it doesn't have yet, and
// zooming back out finds the coarser ones still there. Times are milliseconds.

import { isAbort } from './api.js';
import type { HistoryResponse, HistorySample } from './types.js';

export const AIR = 'ambient';
export const HEATER = 'heater1';
export const HEAT_PUMP = 'valve4';
const MINIMUM_GAP_MS = 1000;
// how many resolutions to keep fetched readings for
const KEPT_LEVELS = 4;
// a summary fetched for a window this many times wider is fetched again for the closer one,
// which comes back as the readings themselves when they are still stored
const SUMMARY_ZOOM = 1.5;

const TEMPERATURE_NAMES: Record<string, string> = { pool: 'pool temp', spa: 'spa temp' };
// the pump just upstream of each body's temperature sensor
const PUMP_NAMES: Record<string, string> = { pool: 'filter', spa: 'aux14' };

/** the server's bucket lengths, in seconds */
export const RESOLUTIONS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2592000];
/** the most points the server sends for one series */
export const MAX_POINTS = 5000;

/** about one point per pixel across a graph showing lengthMs */
export const levelFor = (lengthMs: any, pixels: any) => {
    const wanted = lengthMs / 1000 / Math.max(pixels, 50);
    return RESOLUTIONS.find((seconds) => seconds >= wanted) || RESOLUTIONS[RESOLUTIONS.length - 1];
};

/**
 * the strip drawn around start for a view visibleLength long. Moves a view's length at a time,
 * so scrolling within it leaves the drawn data as it was.
 **/
export const historyWindow = (start: number, visibleLength: number) => {
    const index = Math.floor(start / visibleLength);
    return { from: (index - 1) * visibleLength, to: (index + 3) * visibleLength };
};

/** samples that cross from..to, with one either side so a stepped line reaches the edges */
export const clipped = (samples: any[], from: number, to: number) => {
    if (!samples.length || samples[samples.length - 1].t < from || samples[0].t > to) {
        return [];
    }
    let first = 0;
    while (first < samples.length && samples[first].t < from) {
        first++;
    }
    first = Math.max(0, first - 1);
    let last = samples.length - 1;
    while (last > 0 && samples[last].t > to) {
        last--;
    }
    last = Math.min(samples.length - 1, last + 1);
    return samples.slice(first, last + 1);
};

/**
 * as many points as the server will send, so a window comes back as the readings themselves
 * whenever they are still stored and fit. The bucket length sent with the request is what the
 * server uses when a window has more readings than that
 **/
export const pointsFor = (_spanMs: any, _level: any) => MAX_POINTS;

/** 1 while source (heater1 or valve4) was warming water; the server works it out from the switches */
export const heatingName = (water: any, source: any) => `heating:${water}:${source}`;

/** a point from the server as a sample: a reading holds until the next; a bucket for its span */
const sampleOf = (point: HistorySample, resolution: number) => ({ t: point.t, v: point.v, low: point.low ?? null, high: point.high ?? null, span: resolution * 1000 });

/** history client: production Client, or a test fake that returns HistoryResponse */
export type HistoryClient = {
    fetchHistory(names: string[], from: number | Date, to: number | Date, opts: { token: string; signal?: AbortSignal; maxPoints?: number; resolution?: number }): Promise<HistoryResponse>;
};

export const asHistoryClient = <T extends object>(client: T): HistoryClient => client as unknown as HistoryClient;

/** drops buckets a finer answer replaces; a reading (span 0) is already the finest */
const dropCoarser = (known: any, from: any, to: any, span: any) => {
    for (const [t, sample] of known) {
        const stop = sample.span > 0 ? t + sample.span : t;
        if (t < to && stop > from && sample.span > span) {
            known.delete(t);
        }
    }
};

export class TemperatureHistory {
    [key: string]: any;
    /**
     * water is pool or spa; changed is called whenever there's something new to draw
     **/
    constructor(water: any, client: HistoryClient | object, changed = () => {}, token: () => string = () => '') {
        this.water = water;
        this.client = asHistoryClient(client);
        this.changed = changed;
        this.token = token;
        this.earliest = null;
        this.isLoading = false;
        this.errorMessage = null;
        this.levels = new Map();
        // orders the resolutions by when they were last asked for
        this.uses = 0;
        this.queue = Promise.resolve();
    }

    get temperatureName() {
        return TEMPERATURE_NAMES[this.water];
    }

    get pumpName() {
        return PUMP_NAMES[this.water];
    }

    get names() {
        return [this.temperatureName, AIR, this.pumpName, heatingName(this.water, HEATER), heatingName(this.water, HEAT_PUMP)];
    }

    level(level: any) {
        if (!this.levels.has(level)) {
            this.levels.set(level, { values: new Map(), sorted: new Map(), loaded: [], resolution: 0, used: 0 });
        }
        return this.levels.get(level);
    }

    samples(name: any, level: any) {
        const store = this.levels.get(level);
        return (store && store.sorted.get(name)) || [];
    }

    /** the latest time level has readings for */
    loadedThrough(level: any) {
        const store = this.levels.get(level);
        return store && store.loaded.length ? Math.max(...store.loaded.map((range: any) => range.to)) : null;
    }

    // MARK: loading

    /**
     * fetches whatever part of [from, to] hasn't been fetched at level yet, after any fetch
     * already under way
     **/
    ensureLoaded(from: any, to: any, level: any) {
        this.queue = this.queue.then(() => this.load(from, to, level));
        return this.queue;
    }

    async load(from: any, to: any, level: any) {
        this.level(level).used = ++this.uses;
        const gaps = this.missing(from, to, level);
        if (!gaps.length) {
            return;
        }
        this.isLoading = true;
        this.changed();
        try {
            for (const [start, end] of gaps) {
                const response = await this.client.fetchHistory(this.names, start, end, {
                    token: this.token(),
                    maxPoints: pointsFor(end - start, level),
                    resolution: level
                });
                this.merge(response, level);
                this.record(start, end, level, response.series.some((series: any) => (series.resolution || 0) > 0));
                this.errorMessage = null;
            }
            this.evict(level);
        } catch (error) {
            if (!isAbort(error)) {
                this.errorMessage = errorMessageOf(error);
            }
        } finally {
            this.isLoading = false;
            this.changed();
        }
    }

    /**
     * readings answer any window they overlap. A summary answers one only when it isn't much
     * wider, so zooming in asks again and can come back as the readings if they are still stored
     **/
    covers(loaded: any, from: any, to: any) {
        if (loaded.to <= from || loaded.from >= to) {
            return false;
        }
        return !loaded.summarized || loaded.to - loaded.from <= (to - from) * SUMMARY_ZOOM;
    }

    missing(from: any, to: any, level: any) {
        const covering = this.level(level).loaded.filter((loaded: any) => this.covers(loaded, from, to)).sort((a: any, b: any) => a.from - b.from);
        const gaps: any[] = [];
        let cursor = from;
        for (const loaded of covering) {
            if (loaded.to <= cursor || loaded.from >= to) {
                continue;
            }
            if (loaded.from > cursor) {
                gaps.push([cursor, loaded.from]);
            }
            cursor = Math.max(cursor, loaded.to);
        }
        if (cursor < to) {
            gaps.push([cursor, to]);
        }
        return gaps.filter(([start, end]) => end - start >= MINIMUM_GAP_MS);
    }

    record(from: any, to: any, level: any, summarized: any) {
        const store = this.level(level);
        const merged: any[] = [];
        for (const next of [...store.loaded, { from, to, summarized }].sort((a, b) => a.from - b.from)) {
            const last = merged[merged.length - 1];
            // a closer summary has to stay separate, or the wider one would hide that it was already fetched
            if (last && !last.summarized && !next.summarized && next.from <= last.to) {
                last.to = Math.max(last.to, next.to);
            } else {
                merged.push({ ...next });
            }
        }
        store.loaded = merged;
    }

    merge(response: any, level: any) {
        if (response.earliest !== null && response.earliest !== undefined) {
            this.earliest = this.earliest === null ? response.earliest : Math.min(this.earliest, response.earliest);
        }
        const store = this.level(level);
        for (const series of response.series) {
            const resolution = series.resolution || 0;
            const known = store.values.get(series.name) || new Map();
            dropCoarser(known, response.from, response.to, resolution * 1000);
            for (const point of series.points) {
                if (point && point.v !== null && point.v !== undefined) {
                    known.set(point.t, sampleOf(point, resolution));
                }
            }
            // a bucket already counts the value carried into it
            if (resolution === 0 && series.before && series.before.v !== null && !known.has(series.before.t)) {
                known.set(series.before.t, sampleOf(series.before, 0));
            }
            store.values.set(series.name, known);
            store.sorted.set(series.name, [...known.values()].sort((a, b) => a.t - b.t));
            store.resolution = Math.max(store.resolution, resolution);
        }
    }

    evict(current: any) {
        [...this.levels.entries()]
            .filter(([level]) => level !== current)
            .sort((a, b) => b[1].used - a[1].used)
            .slice(KEPT_LEVELS - 1)
            .forEach(([level]) => this.levels.delete(level));
    }

    // MARK: chart data

    /**
     * the level to draw from..to from: level once it covers the window, otherwise the most
     * recently used one that does, so zooming in shows the coarser lines until finer arrive
     **/
    displayLevel(level: any, from: any, to: any, now = Date.now()) {
        const covers = (store: any) => store.loaded.some((range: any) => range.from <= from && range.to >= Math.min(to, now));
        const wanted = this.levels.get(level);
        if (wanted && covers(wanted)) {
            return level;
        }
        const others = [...this.levels.entries()].filter(([, store]) => covers(store)).sort((a, b) => b[1].used - a[1].used);
        return others.length ? others[0][0] : level;
    }

    /** the coarsest bucket length answered at level, or 0 when every series was readings as recorded */
    resolution(level: any) {
        const store = this.levels.get(level);
        return store ? store.resolution : 0;
    }

    /**
     * times source (the heater or the heat pump) was warming this body of water, ending no later
     * than end; intensity is the share of each stretch it was on, 1 for exact readings
     **/
    heatingSpans(source: any, end: any, level: any) {
        return holds(this.samples(heatingName(this.water, source), level), end)
            .filter((stretch) => stretch.v > 0)
            .map((stretch) => ({ start: stretch.start, end: stretch.end, intensity: Math.min(stretch.v, 1) }));
    }

    /**
     * The water temperature line. Readings persist until they change, so each segment is carried
     * to its end. Each sensor sits just downstream of its pump, so the line only covers times that
     * pump ran, starting at that run's first reading, since an earlier one is stale.
     **/
    waterSegments(end: any, level: any) {
        const readings = this.samples(this.temperatureName, level).filter((sample: any) => sample.t <= end);
        if (!readings.length) {
            return [];
        }
        const pump = this.samples(this.pumpName, level);
        if (!pump.length) {
            return [extended(readings, end)];
        }
        return merged(holds(pump, end).filter((stretch) => stretch.v > 0))
            .map(({ start, end: stop }) => {
                const inside = readings.filter((sample: any) => sample.t >= start && sample.t <= stop);
                return inside.length ? extended(inside, stop) : null;
            })
            .filter(Boolean);
    }

    airLine(end: any, level: any) {
        const readings = this.samples(AIR, level).filter((sample: any) => sample.t <= end);
        return readings.length ? extended(readings, end) : [];
    }
}

/** how long each sample's value held: a reading until the next one, a bucket for its span */
export const holds = (samples: any, end: any) => {
    const result: any[] = [];
    samples.forEach((sample: any, index: any) => {
        if (sample.t >= end) {
            return;
        }
        let stop = index + 1 < samples.length ? samples[index + 1].t : end;
        if (sample.span > 0) {
            stop = Math.min(stop, sample.t + sample.span);
        }
        stop = Math.min(stop, end);
        if (stop > sample.t) {
            result.push({ start: sample.t, end: stop, v: sample.v });
        }
    });
    return result;
};

/** back-to-back stretches joined into one */
const merged = (stretches: any) => {
    const result: any[] = [];
    for (const stretch of stretches) {
        const last = result[result.length - 1];
        if (last && stretch.start <= last.end) {
            last.end = Math.max(last.end, stretch.end);
        } else {
            result.push({ start: stretch.start, end: stretch.end });
        }
    }
    return result;
};

/** readings persist until they change, so the last one holds until end */
export const extended = (readings: any, end: any) => {
    const last = readings[readings.length - 1];
    return last && last.t < end ? [...readings, { ...last, t: end }] : readings;
};

/** the value in effect at t on a stepped line, or null outside it */
export const valueAt = (line: any, t: any) => {
    if (!line.length || t < line[0].t || t > line[line.length - 1].t) {
        return null;
    }
    let value: any = null;
    for (const sample of line) {
        if (sample.t > t) {
            break;
        }
        value = sample.v;
    }
    return value;
};

/** the sample whose value is in effect at t, or null outside the line */
export const sampleAt = (line: any, t: any) => {
    if (!line.length || t < line[0].t || t > line[line.length - 1].t) {
        return null;
    }
    let sample: any = null;
    for (const point of line) {
        if (point.t > t) {
            break;
        }
        sample = point;
    }
    return sample;
};

/**
 * which heat was on at t: the gas heater when both were, else the heat pump, else none.
 * Spans are half-open [start, end) so adjacent stretches don't overlap.
 **/
export const heatingAt = (t: number, heaterSpans: { start: number; end: number }[], heatPumpSpans: { start: number; end: number }[]) => {
    if (heaterSpans.some((span) => span.start <= t && t < span.end)) {
        return 'heater';
    }
    if (heatPumpSpans.some((span) => span.start <= t && t < span.end)) {
        return 'heatPump';
    }
    return null;
};

/**
 * splits each water temperature segment into stroked pieces colored by what was heating, so the
 * line itself shows the heater or heat pump instead of a vertical band. Each piece is
 * { source: 'water' | 'heater' | 'heatPump', points }.
 **/
export const coloredWaterLines = (segments: any[], heaterSpans: any[], heatPumpSpans: any[]) => {
    const cuts: number[] = [];
    for (const span of [...heaterSpans, ...heatPumpSpans]) {
        cuts.push(span.start, span.end);
    }
    const lines: { source: 'water' | 'heater' | 'heatPump'; points: any[] }[] = [];
    for (const segment of segments) {
        if (!segment.length) {
            continue;
        }
        const first = segment[0].t;
        const last = segment[segment.length - 1].t;
        const times = new Set<number>(segment.map((sample: any) => sample.t as number));
        for (const t of cuts) {
            if (t > first && t < last) {
                times.add(t);
            }
        }
        const points = [...times].sort((a, b) => a - b).map((t) => {
            const held = sampleAt(segment, t);
            return held ? { ...held, t } : null;
        }).filter(Boolean);
        if (!points.length) {
            continue;
        }
        let piece: { source: 'water' | 'heater' | 'heatPump'; points: any[] } | null = null;
        for (let i = 0; i < points.length; i++) {
            const point = points[i];
            const next = points[i + 1];
            // color of the horizontal hold that starts here, until the next point
            const at = next ? (point.t + next.t) / 2 : point.t;
            const source = heatingAt(at, heaterSpans, heatPumpSpans) || 'water';
            if (!piece || piece.source !== source) {
                if (piece && i > 0) {
                    // finish the previous color with the horizontal to this time, then the
                    // vertical jump into the new reading — the vertical keeps the old color so
                    // a heater stretch doesn't paint a drop that happened as heating began
                    piece.points.push({ ...points[i - 1], t: point.t });
                    piece.points.push(point);
                }
                piece = { source, points: [point] };
                lines.push(piece);
            } else {
                piece.points.push(point);
            }
        }
    }
    return lines;
};

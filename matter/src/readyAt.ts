// Turns Matter spa-preheat presets into the readyAt the pool API already understands.

export type ReadyAtPolicy = {
    /** wall-clock hour for the default Spa Preheat On; null means start now */
    hour: number | null;
    minute: number;
    timeZone: string | null;
};

export type SpaPreheatKind = 'now' | 'default' | 'plus2h' | 'plus4h';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

type WallParts = {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
};

/** parts of `date` in an IANA zone, or the host local zone when timeZone is null */
export function wallParts(date: Date, timeZone: string | null): WallParts {
    if (!timeZone) {
        return {
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
            hour: date.getHours(),
            minute: date.getMinutes()
        };
    }
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    }).formatToParts(date);
    const pick = (type: Intl.DateTimeFormatPartTypes) => {
        const part = parts.find((entry) => entry.type === type);
        return part ? Number(part.value) : 0;
    };
    return {
        year: pick('year'),
        month: pick('month'),
        day: pick('day'),
        hour: pick('hour'),
        minute: pick('minute')
    };
}

/** UTC instant whose wall clock in timeZone (or local) is the given civil time */
export function instantForWall(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    timeZone: string | null
): Date {
    if (!timeZone) {
        return new Date(year, month - 1, day, hour, minute, 0, 0);
    }
    // start near the same civil numbers treated as UTC, then correct for the zone offset
    let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
    for (let i = 0; i < 4; i++) {
        const got = wallParts(new Date(utcMs), timeZone);
        const gotAsUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, 0);
        const wantAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
        utcMs += wantAsUtc - gotAsUtc;
    }
    return new Date(utcMs);
}

/** adds one calendar day in the wall zone */
function addWallDays(
    year: number,
    month: number,
    day: number,
    days: number,
    timeZone: string | null
): { year: number; month: number; day: number } {
    const noon = instantForWall(year, month, day, 12, 0, timeZone);
    const next = wallParts(new Date(noon.getTime() + days * DAY_MS), timeZone);
    return { year: next.year, month: next.month, day: next.day };
}

/** next occurrence of hour:minute in timeZone (or local), strictly after `now` */
export function nextLocalOccurrence(
    hour: number,
    minute: number,
    now: Date = new Date(),
    timeZone: string | null = null
): Date {
    const today = wallParts(now, timeZone);
    let candidate = instantForWall(today.year, today.month, today.day, hour, minute, timeZone);
    if (candidate.getTime() <= now.getTime()) {
        const tomorrow = addWallDays(today.year, today.month, today.day, 1, timeZone);
        candidate = instantForWall(tomorrow.year, tomorrow.month, tomorrow.day, hour, minute, timeZone);
    }
    return candidate;
}

/** ISO readyAt for a Matter spa-preheat kind, or undefined to start now */
export function readyAtFor(
    kind: SpaPreheatKind,
    policy: ReadyAtPolicy,
    now: Date = new Date()
): string | undefined {
    switch (kind) {
    case 'now':
        return undefined;
    case 'plus2h':
        return new Date(now.getTime() + 2 * HOUR_MS).toISOString();
    case 'plus4h':
        return new Date(now.getTime() + 4 * HOUR_MS).toISOString();
    case 'default':
        if (policy.hour === null) {
            return undefined;
        }
        return nextLocalOccurrence(policy.hour, policy.minute, now, policy.timeZone).toISOString();
    default: {
        const _exhaustive: never = kind;
        return _exhaustive;
    }
    }
}

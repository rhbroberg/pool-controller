import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    instantForWall,
    nextLocalOccurrence,
    readyAtFor,
    wallParts
} from '../src/readyAt.js';

describe('readyAt', () => {
    it('plus2h and plus4h are offsets from now', () => {
        const now = new Date('2026-07-04T15:00:00.000Z');
        assert.equal(readyAtFor('plus2h', { hour: null, minute: 0, timeZone: null }, now), '2026-07-04T17:00:00.000Z');
        assert.equal(readyAtFor('plus4h', { hour: null, minute: 0, timeZone: null }, now), '2026-07-04T19:00:00.000Z');
        assert.equal(readyAtFor('now', { hour: null, minute: 0, timeZone: null }, now), undefined);
    });

    it('default without a configured hour starts now', () => {
        const now = new Date('2026-07-04T15:00:00.000Z');
        assert.equal(readyAtFor('default', { hour: null, minute: 0, timeZone: null }, now), undefined);
    });

    it('default with a local hour picks the next occurrence after now', () => {
        const now = new Date(2026, 6, 4, 15, 0, 0, 0); // local 3pm
        const ready = readyAtFor('default', { hour: 19, minute: 0, timeZone: null }, now);
        assert.ok(ready);
        const date = new Date(ready!);
        assert.equal(date.getHours(), 19);
        assert.equal(date.getMinutes(), 0);
        assert.equal(date.getDate(), 4);

        const late = new Date(2026, 6, 4, 19, 30, 0, 0);
        const tomorrow = readyAtFor('default', { hour: 19, minute: 0, timeZone: null }, late);
        assert.ok(tomorrow);
        const next = new Date(tomorrow!);
        assert.equal(next.getDate(), 5);
        assert.equal(next.getHours(), 19);
    });

    it('nextLocalOccurrence in America/New_York lands on the wall clock', () => {
        // 2026-01-15 20:00 UTC is 15:00 EST
        const now = new Date('2026-01-15T20:00:00.000Z');
        const ready = nextLocalOccurrence(19, 0, now, 'America/New_York');
        const parts = wallParts(ready, 'America/New_York');
        assert.equal(parts.hour, 19);
        assert.equal(parts.minute, 0);
        assert.equal(parts.day, 15);
        assert.ok(ready.getTime() > now.getTime());
    });

    it('instantForWall round-trips a New York civil time', () => {
        const instant = instantForWall(2026, 7, 4, 19, 30, 'America/New_York');
        const parts = wallParts(instant, 'America/New_York');
        assert.deepEqual(parts, { year: 2026, month: 7, day: 4, hour: 19, minute: 30 });
    });
});

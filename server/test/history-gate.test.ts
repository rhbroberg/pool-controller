'use strict';
// Parallel history pulls are capped so a small Pi cannot be wedged by many wide windows at once.
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { withHistorySlot, resetHistoryGate } = require('../utils/historyGate');

describe('history concurrency gate', () => {
    beforeEach(() => {
        resetHistoryGate();
        process.env.POOL_HISTORY_CONCURRENCY = '1';
    });

    it('runs one request and refuses a second while the first is in flight', async () => {
        let release!: () => void;
        const hold = new Promise<void>((resolve) => { release = resolve; });

        const first = withHistorySlot(async () => {
            await hold;
            return 'ok';
        });

        await new Promise((r) => setImmediate(r));

        await assert.rejects(
            () => withHistorySlot(async () => 'nope'),
            (err: any) => err.status === 503 && /too many history/i.test(err.message)
        );

        release();
        assert.equal(await first, 'ok');
        assert.equal(await withHistorySlot(async () => 'again'), 'again');
    });
});

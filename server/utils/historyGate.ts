/**
 * Caps how many GET /history (and availability) handlers run at once on this process, so a small
 * Pi cannot be wedged by parallel wide-window pulls. Override with POOL_HISTORY_CONCURRENCY.
 **/
let inflight = 0;

var maxInflight = () => {
    const raw = process.env.POOL_HISTORY_CONCURRENCY;
    const n = raw ? Number(raw) : 2;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 2;
};

export var withHistorySlot = async <T>(run: () => Promise<T>): Promise<T> => {
    if (inflight >= maxInflight()) {
        const err: any = {
            status: 503,
            message: 'too many history requests; try again shortly',
            headers: { 'Retry-After': '2' }
        };
        throw err;
    }
    inflight += 1;
    try {
        return await run();
    } finally {
        inflight -= 1;
    }
};

/** for tests */
export var resetHistoryGate = () => {
    inflight = 0;
};

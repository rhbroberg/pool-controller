/**
 * Limits password and guest sign-in attempts so an open host can't be guessed forever.
 * Failures are counted per client address and per account name; a success clears that account's
 * bucket. Limits and the window can be overridden with POOL_LOGIN_MAX_ATTEMPTS and
 * POOL_LOGIN_WINDOW_MS (mostly for tests).
 **/
type Bucket = { failures: number[]; };

const DEFAULT_MAX = 5;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

const byIp = new Map<string, Bucket>();
const byAccount = new Map<string, Bucket>();

var maxAttempts = () => {
    const raw = process.env.POOL_LOGIN_MAX_ATTEMPTS;
    const n = raw ? Number(raw) : DEFAULT_MAX;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX;
};

var windowMs = () => {
    const raw = process.env.POOL_LOGIN_WINDOW_MS;
    const n = raw ? Number(raw) : DEFAULT_WINDOW_MS;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_WINDOW_MS;
};

var prune = (bucket: Bucket, now: number) => {
    const since = now - windowMs();
    bucket.failures = bucket.failures.filter((t) => t > since);
};

var take = (store: Map<string, Bucket>, key: string, now: number) => {
    let bucket = store.get(key);
    if (!bucket) {
        bucket = { failures: [] };
        store.set(key, bucket);
    }
    prune(bucket, now);
    return bucket;
};

var retryAfterSeconds = (bucket: Bucket, now: number) => {
    const oldest = bucket.failures[0];
    if (oldest === undefined) {
        return 1;
    }
    return Math.max(1, Math.ceil((oldest + windowMs() - now) / 1000));
};

/** Address the request came from; behind one trusted proxy use the first X-Forwarded-For hop. */
export var clientAddress = (req: { ip?: string; socket?: { remoteAddress?: string }; headers?: Record<string, unknown> }) => {
    if (req.ip && req.ip !== '::1' && req.ip !== ':ffff:127.0.0.1') {
        return req.ip;
    }
    const forwarded = req.headers && req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
        return forwarded.split(',')[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded[0]) {
        return String(forwarded[0]).split(',')[0].trim();
    }
    return req.socket && req.socket.remoteAddress || 'unknown';
};

export var assertLoginAllowed = (ip: string, account?: string) => {
    const now = Date.now();
    const ipBucket = take(byIp, ip, now);
    if (ipBucket.failures.length >= maxAttempts()) {
        const err: any = {
            status: 429,
            message: 'too many sign-in attempts; try again later',
            headers: { 'Retry-After': String(retryAfterSeconds(ipBucket, now)) }
        };
        throw err;
    }
    if (account) {
        const accountBucket = take(byAccount, account.toLowerCase(), now);
        if (accountBucket.failures.length >= maxAttempts()) {
            const err: any = {
                status: 429,
                message: 'too many sign-in attempts; try again later',
                headers: { 'Retry-After': String(retryAfterSeconds(accountBucket, now)) }
            };
            throw err;
        }
    }
};

export var recordLoginFailure = (ip: string, account?: string) => {
    const now = Date.now();
    take(byIp, ip, now).failures.push(now);
    if (account) {
        take(byAccount, account.toLowerCase(), now).failures.push(now);
    }
};

export var recordLoginSuccess = (ip: string, account?: string) => {
    byIp.delete(ip);
    if (account) {
        byAccount.delete(account.toLowerCase());
    }
};

/** Clears every bucket; for tests. */
export var resetLoginThrottle = () => {
    byIp.clear();
    byAccount.clear();
};

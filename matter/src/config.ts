// Environment for the Matter bridge. Talks to the pool API on localhost when the container
// uses host networking; the token must have the control scope (a user or admin account).

export type BridgeConfig = {
    apiUrl: string;
    apiBase: string;
    token: string | null;
    email: string | null;
    password: string | null;
    storagePath: string;
    port: number;
    passcode: number;
    discriminator: number;
    vendorId: number;
    productId: number;
    uniqueId: string;
    /** local hour (0–23) used when Matter turns Spa Preheat on without a +Nh preset */
    spaReadyHour: number | null;
    spaReadyMinute: number;
    /** IANA zone for spaReadyHour; null means the host's local zone */
    timeZone: string | null;
    /**
     * limit mDNS to one interface (e.g. en0). Required on Macs with VPN/utun adapters —
     * otherwise Apple Home often shows No Response after commissioning.
     */
    mdnsNetworkInterface: string | null;
    /** expose administrator-only server log maintenance to Matter administrators */
    serverLogs?: boolean;
    /** expose administrator-only database backups to Matter administrators */
    databaseBackups?: boolean;
};

const numberEnv = (env: NodeJS.ProcessEnv, name: string, fallback: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') {
        return fallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
        throw new Error(`${name} must be a number`);
    }
    return value;
};

const optionalHour = (env: NodeJS.ProcessEnv, name: string): number | null => {
    const raw = env[name];
    if (raw === undefined || raw === '') {
        return null;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 23) {
        throw new Error(`${name} must be an integer hour 0–23`);
    }
    return value;
};

/** reads process.env; throws when required Matter credentials are missing */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
    const token = env.POOL_MATTER_TOKEN?.trim() || null;
    const email = env.POOL_MATTER_EMAIL?.trim() || null;
    const password = env.POOL_MATTER_PASSWORD || null;
    if (!token && !(email && password)) {
        throw new Error('set POOL_MATTER_TOKEN, or POOL_MATTER_EMAIL and POOL_MATTER_PASSWORD');
    }

    const spaReadyMinute = numberEnv(env, 'POOL_MATTER_SPA_READY_MINUTE', 0);
    if (!Number.isInteger(spaReadyMinute) || spaReadyMinute < 0 || spaReadyMinute > 59) {
        throw new Error('POOL_MATTER_SPA_READY_MINUTE must be an integer 0–59');
    }

    return {
        apiUrl: (env.POOL_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, ''),
        apiBase: env.POOL_API_BASE || '/rhbroberg/pool-api/1.0.0',
        token,
        email,
        password,
        storagePath: env.POOL_MATTER_STORAGE || './data',
        port: numberEnv(env, 'POOL_MATTER_PORT', 5540),
        passcode: numberEnv(env, 'POOL_MATTER_PASSCODE', 20202021),
        discriminator: numberEnv(env, 'POOL_MATTER_DISCRIMINATOR', 3840),
        vendorId: numberEnv(env, 'POOL_MATTER_VENDOR_ID', 0xfff1),
        productId: numberEnv(env, 'POOL_MATTER_PRODUCT_ID', 0x8005),
        uniqueId: env.POOL_MATTER_UNIQUE_ID || 'pool-controller-bridge',
        spaReadyHour: optionalHour(env, 'POOL_MATTER_SPA_READY_HOUR'),
        spaReadyMinute,
        timeZone: env.POOL_MATTER_TIMEZONE?.trim() || null,
        mdnsNetworkInterface:
            env.POOL_MATTER_MDNS_INTERFACE?.trim()
            || env.MATTER_MDNS_NETWORKINTERFACE?.trim()
            || null,
        serverLogs: env.POOL_MATTER_SERVER_LOGS === '1',
        databaseBackups: env.POOL_MATTER_DATABASE_BACKUPS === '1'
    };
}

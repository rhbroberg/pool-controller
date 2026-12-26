// Environment for the MCP server. HTTP requires a bearer token of its own; the
// process talks to the pool API with a dedicated account token or login.

export type McpTransport = 'http' | 'stdio';

export type McpConfig = {
    apiUrl: string;
    apiBase: string;
    token: string | null;
    email: string | null;
    password: string | null;
    authToken: string | null;
    allowControl: boolean;
    transport: McpTransport;
    host: string;
    port: number;
    allowedHosts: string[];
};

const truthy = (raw: string | undefined) => raw === '1' || raw?.toLowerCase() === 'true';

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

const splitHosts = (raw: string | undefined): string[] =>
    (raw ?? '')
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean);

/** reads process.env; throws when required credentials are missing */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
    const token = env.POOL_MCP_TOKEN?.trim() || null;
    const email = env.POOL_MCP_EMAIL?.trim() || null;
    const password = env.POOL_MCP_PASSWORD || null;
    if (!token && !(email && password)) {
        throw new Error('set POOL_MCP_TOKEN, or POOL_MCP_EMAIL and POOL_MCP_PASSWORD');
    }

    const transportRaw = (env.POOL_MCP_TRANSPORT || 'http').trim().toLowerCase();
    if (transportRaw !== 'http' && transportRaw !== 'stdio') {
        throw new Error('POOL_MCP_TRANSPORT must be http or stdio');
    }
    const transport: McpTransport = transportRaw;

    const authToken = env.POOL_MCP_AUTH_TOKEN?.trim() || null;
    if (transport === 'http' && !authToken) {
        throw new Error('set POOL_MCP_AUTH_TOKEN for the HTTP MCP endpoint');
    }

    const port = numberEnv(env, 'POOL_MCP_PORT', 3100);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('POOL_MCP_PORT must be an integer 1–65535');
    }

    return {
        apiUrl: (env.POOL_API_URL || 'http://127.0.0.1:3000').replace(/\/$/, ''),
        apiBase: env.POOL_API_BASE || '/rhbroberg/pool-api/1.0.0',
        token,
        email,
        password,
        authToken,
        allowControl: truthy(env.POOL_MCP_ALLOW_CONTROL),
        transport,
        host: env.POOL_MCP_HOST?.trim() || '127.0.0.1',
        port,
        allowedHosts: splitHosts(env.POOL_MCP_ALLOWED_HOSTS)
    };
}

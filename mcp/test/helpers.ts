import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { McpConfig } from '../src/config.js';
import { createPoolMcpHttp, listenPoolMcpHttp, type PoolMcpHttp } from '../src/http.js';
import { PoolClient } from '../src/pool-client.js';

export const AUTH = 'mcp-secret';
export const POOL_TOKEN = 'pool-token';

export type RecordedCall = {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: unknown;
};

export type FakePool = {
    url: string;
    calls: RecordedCall[];
    close: () => Promise<void>;
    setHandler: (handler: FakeHandler) => void;
};

export type FakeHandler = (call: RecordedCall) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

const headerMap = (req: IncomingMessage): Record<string, string> => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
            headers[key] = value;
        }
    }
    return headers;
};

const readJson = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    if (!chunks.length) {
        return undefined;
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

export const defaultPoolHandler: FakeHandler = (call) => {
    const path = new URL(call.url, 'http://pool.local').pathname.replace('/rhbroberg/pool-api/1.0.0', '');
    if (path === '/users/login' && call.method === 'POST') {
        const body = call.body as { email?: string; password?: string };
        if (body?.email === 'mcp' && body?.password === 'mcp-password') {
            return { status: 200, body: { token: POOL_TOKEN, role: 'user' } };
        }
        return { status: 401, body: { message: 'incorrect name or password' } };
    }
    if (call.headers['x-auth'] !== POOL_TOKEN) {
        return { status: 401, body: { message: 'sign in to do that' } };
    }
    if (path === '/users/me') {
        return { status: 200, body: { email: 'mcp', role: 'user' } };
    }
    if (path === '/status') {
        return { status: 200, body: [{ name: 'pool temp', value: 78 }, { name: 'filter', value: 1 }] };
    }
    if (path === '/devices' && call.method === 'GET') {
        return { status: 200, body: ['filter', 'lights'] };
    }
    if (path.startsWith('/devices/') && call.method === 'GET') {
        return { status: 200, body: { id: path.split('/')[2], state: true } };
    }
    if (path.startsWith('/devices/') && call.method === 'PUT') {
        return { status: 200, body: { id: path.split('/')[2], state: path.endsWith('/true') } };
    }
    if (path === '/tasks' && call.method === 'GET') {
        return {
            status: 200,
            body: { pool: { on: false }, spaPreheat: { on: false, scheduled: null }, spaParty: { on: false }, dark: false }
        };
    }
    if (path.startsWith('/tasks/') && call.method === 'PUT') {
        return {
            status: 200,
            body: { pool: { on: path.endsWith('/pool') }, spaPreheat: { on: false, scheduled: null }, spaParty: { on: false } }
        };
    }
    if (path === '/heating') {
        return { status: 200, body: { units: 'fahrenheit', target: 'pool', estimate: null } };
    }
    if (path.startsWith('/heating/setpoints/') && call.method === 'GET') {
        return { status: 200, body: { body: 'pool', device: 'heater1', setpoint: 84, units: 'fahrenheit' } };
    }
    if (path.startsWith('/heating/setpoints/') && call.method === 'PUT') {
        return { status: 200, body: { setpoint: 86, previousSetpoint: 84 } };
    }
    if (path === '/chlorinator' && call.method === 'GET') {
        return { status: 200, body: { setpoint: 70, minimum: 0, maximum: 100, step: 5, reachesController: true } };
    }
    if (path.startsWith('/chlorinator/setpoint/') && call.method === 'PUT') {
        return {
            status: 200,
            body: { setpoint: Number(path.split('/')[3]), minimum: 0, maximum: 100, step: 5, reachesController: true }
        };
    }
    if (path === '/heating/model') {
        return { status: 200, body: { model: null } };
    }
    if (path === '/weather') {
        return { status: 200, body: { configured: true, today: { high: 72 } } };
    }
    if (path === '/history') {
        return { status: 200, body: { series: [] } };
    }
    if (path === '/history/availability') {
        return { status: 200, body: { days: [] } };
    }
    if (path === '/events') {
        return { status: 200, body: { events: [], next: null } };
    }
    if (path === '/events/users') {
        return { status: 200, body: ['mcp'] };
    }
    if (path === '/panel/display') {
        return { status: 200, body: { line1: 'POOL', line2: '78' } };
    }
    if (path.startsWith('/panel/keys/') && call.method === 'PUT') {
        return { status: 200, body: { key: path.split('/')[3] } };
    }
    if (path.startsWith('/water/mode/') && call.method === 'PUT') {
        return { status: 200, body: { mode: path.split('/')[3] } };
    }
    if (path === '/system/info') {
        return { status: 200, body: { service: 'pool-controller', version: '1.0.0', commit: 'test' } };
    }
    if (path === '/temperature') {
        return { status: 200, body: { pool: 78, spa: 80 } };
    }
    if (path.startsWith('/temperature/heater/') && call.method === 'GET') {
        return { status: 200, body: { state: 'off' } };
    }
    if (path.startsWith('/temperature/heater/') && call.method === 'PUT') {
        return { status: 200, body: { state: path.endsWith('/on') ? 'on' : 'off' } };
    }
    if (path.startsWith('/temperature/')) {
        return { status: 200, body: { temperature: 78 } };
    }
    if (path === '/filtration') {
        return { status: 200, body: ['pool'] };
    }
    if (path.startsWith('/filtration/') && call.method === 'GET') {
        return { status: 200, body: { state: true } };
    }
    if (path.startsWith('/filtration/') && call.method === 'PUT') {
        return { status: 200, body: { state: path.endsWith('/true') } };
    }
    if (path === '/lighting') {
        return { status: 200, body: ['underwater', 'yard'] };
    }
    if (path.startsWith('/lighting/') && call.method === 'GET') {
        return { status: 200, body: { state: false } };
    }
    if (path.startsWith('/lighting/') && call.method === 'PUT') {
        return { status: 200, body: { state: path.endsWith('/true') } };
    }
    return { status: 404, body: { message: `no fake route for ${call.method} ${path}` } };
};

export async function startFakePool(handler: FakeHandler = defaultPoolHandler): Promise<FakePool> {
    let current = handler;
    const calls: RecordedCall[] = [];
    const server = createServer((req, res) => {
        void (async () => {
            const call: RecordedCall = {
                method: req.method || 'GET',
                url: req.url || '/',
                headers: headerMap(req),
                body: await readJson(req)
            };
            calls.push(call);
            const result = await current(call);
            res.statusCode = result.status;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(result.body));
        })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('fake pool did not bind a port');
    }
    return {
        url: `http://127.0.0.1:${address.port}`,
        calls,
        setHandler: (next) => {
            current = next;
        },
        close: () => closeServer(server)
    };
}

export function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
    });
}

export function testConfig(overrides: Partial<McpConfig> = {}): McpConfig {
    return {
        apiUrl: 'http://127.0.0.1:3000',
        apiBase: '/rhbroberg/pool-api/1.0.0',
        token: POOL_TOKEN,
        email: null,
        password: null,
        authToken: AUTH,
        allowControl: false,
        transport: 'http',
        host: '127.0.0.1',
        port: 0,
        allowedHosts: [],
        ...overrides
    };
}

export function poolClient(apiUrl: string, token: string | null = POOL_TOKEN): PoolClient {
    return new PoolClient({
        apiUrl,
        apiBase: '/rhbroberg/pool-api/1.0.0',
        token,
        email: token ? null : 'mcp',
        password: token ? null : 'mcp-password'
    });
}

export async function connectClient(http: PoolMcpHttp, token = AUTH): Promise<Client> {
    const client = new Client({ name: 'pool-mcp-test', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1/mcp'), {
        fetch: (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set('Authorization', `Bearer ${token}`);
            headers.set('Host', '127.0.0.1');
            return http.fetch(new Request(url, { ...init, headers }));
        }
    });
    await client.connect(transport);
    return client;
}

export async function startHttpFixture(options: {
    allowControl?: boolean;
    pool?: FakePool;
} = {}) {
    const pool = options.pool ?? await startFakePool();
    const config = testConfig({
        apiUrl: pool.url,
        allowControl: options.allowControl ?? false,
        port: 0
    });
    const client = poolClient(pool.url);
    await client.ensureAuth();
    const listening = await listenPoolMcpHttp({ ...config, port: 0 }, client);
    const address = listening.server.address();
    if (!address || typeof address === 'string') {
        throw new Error('MCP HTTP did not bind a port');
    }
    return {
        pool,
        config,
        client,
        http: listening.http,
        server: listening.server,
        url: `http://127.0.0.1:${address.port}`,
        close: async () => {
            await listening.http.close();
            await closeServer(listening.server);
            if (!options.pool) {
                await pool.close();
            }
        }
    };
}

export function inProcessHttp(poolUrl: string, allowControl = false): PoolMcpHttp {
    return createPoolMcpHttp(testConfig({ apiUrl: poolUrl, allowControl }), poolClient(poolUrl));
}

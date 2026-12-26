import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
    createMcpHandler,
    hostHeaderValidationResponse,
    localhostAllowedHostnames,
    localhostAllowedOrigins,
    originValidationResponse,
    requireBearerAuth,
    type McpHttpHandler
} from '@modelcontextprotocol/server';
import { staticTokenVerifier } from './auth.js';
import type { McpConfig } from './config.js';
import { createPoolMcpServer } from './mcp-server.js';
import type { PoolClient } from './pool-client.js';

export type PoolMcpHttp = {
    handler: McpHttpHandler;
    fetch: (request: Request) => Promise<Response>;
    close: () => Promise<void>;
};

const readBody = async (req: IncomingMessage): Promise<Buffer | undefined> => {
    if (req.method === 'GET' || req.method === 'HEAD') {
        return undefined;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return chunks.length ? Buffer.concat(chunks) : undefined;
};

export async function toWebRequest(req: IncomingMessage, fallbackHost: string): Promise<Request> {
    const host = req.headers.host || fallbackHost;
    const url = `http://${host}${req.url || '/'}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) {
            continue;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                headers.append(key, item);
            }
        } else {
            headers.set(key, value);
        }
    }
    const body = await readBody(req);
    const init: RequestInit & { duplex?: 'half' } = {
        method: req.method || 'GET',
        headers
    };
    if (body) {
        init.body = new Uint8Array(body);
        init.duplex = 'half';
    }
    return new Request(url, init);
}

export async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
        res.setHeader(key, value);
    });
    if (!response.body) {
        res.end();
        return;
    }
    const reader = response.body.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            res.write(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }
    res.end();
}

export function allowedHostnames(config: Pick<McpConfig, 'host' | 'allowedHosts'>): string[] {
    const hosts = new Set(localhostAllowedHostnames());
    if (config.host && config.host !== '0.0.0.0' && config.host !== '::') {
        hosts.add(config.host);
    }
    for (const host of config.allowedHosts) {
        hosts.add(host);
    }
    return [...hosts];
}

export function createPoolMcpHttp(config: McpConfig, client: PoolClient): PoolMcpHttp {
    if (!config.authToken) {
        throw new Error('POOL_MCP_AUTH_TOKEN is required for HTTP');
    }
    const handler = createMcpHandler(() => createPoolMcpServer({
        client,
        allowControl: config.allowControl
    }));
    const gate = requireBearerAuth({
        verifier: staticTokenVerifier(config.authToken),
        requiredScopes: ['mcp']
    });
    const hosts = allowedHostnames(config);
    const origins = [...new Set([...localhostAllowedOrigins(), ...config.allowedHosts])];

    const fetchHandler = async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        if (url.pathname === '/health') {
            return Response.json({
                ok: true,
                service: 'pool-mcp',
                control: config.allowControl
            });
        }

        const hostRejected = hostHeaderValidationResponse(request, hosts);
        if (hostRejected) {
            return hostRejected;
        }
        const originRejected = originValidationResponse(request, origins);
        if (originRejected) {
            return originRejected;
        }

        if (url.pathname !== '/mcp') {
            return Response.json({ message: 'not found' }, { status: 404 });
        }

        const auth = await gate(request);
        if (auth instanceof Response) {
            return auth;
        }
        return handler.fetch(request, { authInfo: auth });
    };

    return {
        handler,
        fetch: fetchHandler,
        close: () => handler.close()
    };
}

export async function listenPoolMcpHttp(
    config: McpConfig,
    client: PoolClient
): Promise<{ server: Server; http: PoolMcpHttp }> {
    const http = createPoolMcpHttp(config, client);
    const fallbackHost = `${config.host}:${config.port}`;
    const server = createServer((req, res) => {
        void (async () => {
            try {
                const request = await toWebRequest(req, fallbackHost);
                const response = await http.fetch(request);
                await writeWebResponse(res, response);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!res.headersSent) {
                    res.statusCode = 500;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ message }));
                } else {
                    res.end();
                }
            }
        })();
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => resolve());
    });
    return { server, http };
}

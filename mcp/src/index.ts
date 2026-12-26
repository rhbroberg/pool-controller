#!/usr/bin/env node
// MCP server process: Streamable HTTP by default, stdio when POOL_MCP_TRANSPORT=stdio.

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from './config.js';
import { listenPoolMcpHttp } from './http.js';
import { createPoolMcpServer } from './mcp-server.js';
import { PoolClient } from './pool-client.js';

async function main() {
    const config = loadConfig();
    const client = new PoolClient({
        apiUrl: config.apiUrl,
        apiBase: config.apiBase,
        token: config.token,
        email: config.email,
        password: config.password
    });
    await client.ensureAuth();
    console.error(`authenticated to ${config.apiUrl}${config.apiBase}`);
    console.error(config.allowControl
        ? 'control tools enabled'
        : 'read-only: set POOL_MCP_ALLOW_CONTROL=1 to register write tools');

    if (config.transport === 'stdio') {
        serveStdio(() => createPoolMcpServer({ client, allowControl: config.allowControl }));
        console.error('MCP stdio ready');
        return;
    }

    const { server, http } = await listenPoolMcpHttp(config, client);
    console.error(`MCP HTTP listening on http://${config.host}:${config.port}/mcp`);

    const shutdown = async (signal: string) => {
        console.error(`shutting down on ${signal}`);
        await http.close();
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
});

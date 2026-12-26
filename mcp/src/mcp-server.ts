import { McpServer } from '@modelcontextprotocol/server';
import type { PoolClient } from './pool-client.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import { registerTools } from './tools.js';

export type PoolMcpOptions = {
    client: PoolClient;
    allowControl: boolean;
};

export function createPoolMcpServer(options: PoolMcpOptions): McpServer {
    const server = new McpServer({
        name: 'pool-controller',
        version: '1.0.0'
    });
    registerTools(server, options);
    registerResources(server, options.client);
    registerPrompts(server);
    return server;
}

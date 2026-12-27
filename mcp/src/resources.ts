import type { McpServer } from '@modelcontextprotocol/server';
import type { PoolClient } from './pool-client.js';

const jsonResource = async (client: PoolClient, uri: URL, route: string, ok: number[] = [200]) => {
    const value = await client.get(route, undefined, ok);
    return {
        contents: [{
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(value, null, 2)
        }]
    };
};

export function registerResources(server: McpServer, client: PoolClient): void {
    const entries: Array<{ name: string; uri: string; title: string; route: string; ok?: number[] }> = [
        { name: 'account', uri: 'pool://account', title: 'Signed-in account', route: '/users/me' },
        { name: 'status', uri: 'pool://status', title: 'Pool status', route: '/status' },
        { name: 'tasks', uri: 'pool://tasks', title: 'Pool tasks', route: '/tasks' },
        { name: 'heating', uri: 'pool://heating', title: 'Heating', route: '/heating' },
        { name: 'chlorinator', uri: 'pool://chlorinator', title: 'Chlorinator setpoint', route: '/chlorinator' },
        { name: 'weather', uri: 'pool://weather', title: 'Weather', route: '/weather' },
        { name: 'panel', uri: 'pool://panel', title: 'Panel display', route: '/panel/display', ok: [200, 404] },
        { name: 'system', uri: 'pool://system', title: 'System info', route: '/system/info' }
    ];

    for (const entry of entries) {
        server.registerResource(
            entry.name,
            entry.uri,
            {
                title: entry.title,
                description: entry.title,
                mimeType: 'application/json'
            },
            async (uri) => jsonResource(client, uri, entry.route, entry.ok)
        );
    }
}

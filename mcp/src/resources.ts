import type { McpServer } from '@modelcontextprotocol/server';
import type { PoolClient } from './pool-client.js';

const jsonResource = async (client: PoolClient, uri: URL, route: string, ok: number[] = [200]) => {
    if (route.startsWith('/maintenance/logs')) {
        const account = await client.get('/users/me');
        if (!account || typeof account !== 'object' || Array.isArray(account) || account.role !== 'admin') {
            throw new Error('only an administrator can view or manage server logs');
        }
    }
    if (route.startsWith('/maintenance/backups')) {
        const account = await client.get('/users/me');
        if (!account || typeof account !== 'object' || Array.isArray(account) || account.role !== 'admin') {
            throw new Error('only an administrator can manage database backups');
        }
    }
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
        { name: 'system', uri: 'pool://system', title: 'System info', route: '/system/info' },
        { name: 'server-logs', uri: 'pool://maintenance/logs', title: 'Maintenance: latest server logs (administrator)', route: '/maintenance/logs' },
        { name: 'database-backups', uri: 'pool://maintenance/backups', title: 'Maintenance: database backups (administrator)', route: '/maintenance/backups' },
        { name: 'server-log-rotation', uri: 'pool://maintenance/logs/rotation', title: 'Maintenance: server log rotation (administrator)', route: '/maintenance/logs/rotation' }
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

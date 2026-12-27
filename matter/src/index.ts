#!/usr/bin/env node
// Matter bridge process: mirrors the pool API into a LAN Matter fabric.

import { startBridge } from './bridge.js';
import { loadConfig } from './config.js';
import { PoolClient } from './pool-client.js';
import { PoolBridgeSync } from './sync.js';
import { ChlorinatorSync } from './chlorinator.js';
import { MatterServerLogs } from './server-logs.js';
import { MatterDatabaseBackups } from './database-backups.js';

const POLL_MS = 60_000;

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
    console.log(`authenticated to ${config.apiUrl}${config.apiBase}`);

    const chlorinator = new ChlorinatorSync(client);
    const sync = new PoolBridgeSync({
        client,
        chlorinator,
        policy: {
            hour: config.spaReadyHour,
            minute: config.spaReadyMinute,
            timeZone: config.timeZone
        }
    });
    await sync.refresh();

    const bridge = await startBridge(
        config,
        sync,
        config.serverLogs ? new MatterServerLogs(client) : undefined,
        config.databaseBackups ? new MatterDatabaseBackups(client) : undefined
    );
    console.log(`Matter bridge listening on UDP/TCP ${config.port}; storage ${config.storagePath}`);

    const push = async () => {
        try {
            await bridge.applySnapshot(sync.state);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`could not push Matter state: ${message}`);
        }
    };

    const disconnectLive = client.connectLive({
        onReadings: (readings) => {
            sync.applyReadings(readings);
            void push();
        },
        onTasks: (tasks) => {
            sync.applyTasks(tasks);
            void push();
        },
        onChlorinator: (state) => {
            chlorinator.apply(state);
            void push();
        },
        onConnect: () => console.log('live updates connected'),
        onDisconnect: () => console.warn('live updates disconnected; polling continues')
    });

    const poll = setInterval(() => {
        void sync.refresh().then(push).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`poll refresh failed: ${message}`);
        });
    }, POLL_MS);
    poll.unref?.();

    const shutdown = async (signal: string) => {
        console.log(`shutting down on ${signal}`);
        clearInterval(poll);
        disconnectLive();
        await chlorinator.close();
        await bridge.stop();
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

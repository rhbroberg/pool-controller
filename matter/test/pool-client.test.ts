import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { PoolClient } from '../src/pool-client.js';

class FakeSocket extends EventEmitter {
    disconnect() {
        this.emit('disconnect');
    }
}

describe('PoolClient', () => {
    it('logs in when no token is supplied and sends x-auth on writes', async () => {
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = String(input);
            calls.push({ url, init });
            if (url.endsWith('/users/login')) {
                return new Response(JSON.stringify({ token: 'tok', role: 'user' }), { status: 200 });
            }
            if (url.includes('/tasks/pool')) {
                assert.equal((init?.headers as Record<string, string>)['x-auth'], 'tok');
                return new Response(JSON.stringify({
                    pool: { on: true },
                    spaPreheat: { on: false, scheduled: null },
                    spaParty: { on: false }
                }), { status: 200 });
            }
            throw new Error(`unexpected ${url}`);
        };

        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            email: 'matter',
            password: 'matter-password',
            fetchImpl
        });
        await client.setTask('pool', true);
        assert.equal(calls[0].url, 'http://pool:3000/rhbroberg/pool-api/1.0.0/users/login');
        assert.equal(calls[1].url, 'http://pool:3000/rhbroberg/pool-api/1.0.0/tasks/pool');
    });

    it('forwards live readings and tasks from socket.io', async () => {
        const socket = new FakeSocket();
        let seenToken: string | null = null;
        const client = new PoolClient({
            apiUrl: 'http://127.0.0.1:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            socketFactory: (_url, token) => {
                seenToken = token;
                return socket as never;
            }
        });

        const seen: { readings?: unknown; tasks?: unknown } = {};
        const stop = client.connectLive({
            onReadings: (readings) => {
                seen.readings = readings;
            },
            onTasks: (tasks) => {
                seen.tasks = tasks;
            }
        });

        assert.equal(seenToken, 'tok');
        socket.emit('readings', { readings: [{ name: 'filter', value: 1 }] });
        socket.emit('tasks', { pool: { on: true }, spaPreheat: { on: false, scheduled: null }, spaParty: { on: false } });
        assert.deepEqual(seen.readings, [{ name: 'filter', value: 1 }]);
        assert.equal((seen.tasks as { pool: { on: boolean } }).pool.on, true);
        stop();
    });

    it('sends x-auth on status reads', async () => {
        const headersSeen: Array<Record<string, string> | undefined> = [];
        const fetchImpl: typeof fetch = async (_input, init) => {
            headersSeen.push(init?.headers as Record<string, string> | undefined);
            return new Response(JSON.stringify([{ name: 'filter', value: 1 }]), { status: 200 });
        };
        const client = new PoolClient({
            apiUrl: 'http://127.0.0.1:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl
        });
        await client.getStatus();
        assert.equal(headersSeen[0]?.['x-auth'], 'tok');
    });

    it('includes readyAt only when turning spa preheat on', async () => {
        const bodies: unknown[] = [];
        const fetchImpl: typeof fetch = async (_input, init) => {
            bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
            return new Response(JSON.stringify({
                pool: { on: false },
                spaPreheat: { on: false, scheduled: { readyAt: '2026-07-04T19:00:00.000Z' } },
                spaParty: { on: false }
            }), { status: 200 });
        };
        const client = new PoolClient({
            apiUrl: 'http://127.0.0.1:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl
        });
        await client.setSpaPreheat(true, '2026-07-04T19:00:00.000Z');
        await client.setSpaPreheat(false, 'ignored');
        assert.deepEqual(bodies[0], { on: true, readyAt: '2026-07-04T19:00:00.000Z' });
        assert.deepEqual(bodies[1], { on: false });
    });
});

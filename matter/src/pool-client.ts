// Thin client for the pool REST API and its socket.io live events.

import { io, type Socket } from 'socket.io-client';
import type { ChlorinatorState } from './chlorinator.js';

export type Reading = {
    name: string;
    value: number | boolean | string;
    timestamp?: string;
};

export type TasksState = {
    pool: { on: boolean };
    spaPreheat: {
        on: boolean;
        scheduled: { readyAt: string; startAt?: string } | null;
    };
    spaParty: { on: boolean };
    dark?: boolean;
};

export type SocketFactory = (url: string, token: string | null) => Socket;

export type PoolClientOptions = {
    apiUrl: string;
    apiBase: string;
    token?: string | null;
    email?: string | null;
    password?: string | null;
    fetchImpl?: typeof fetch;
    socketFactory?: SocketFactory;
};

export type LiveHandlers = {
    onReadings?: (readings: Reading[]) => void;
    onTasks?: (tasks: TasksState) => void;
    onChlorinator?: (chlorinator: ChlorinatorState) => void;
    onDisconnect?: () => void;
    onConnect?: () => void;
};

type Json = Record<string, unknown> | unknown[] | null;

const defaultSocketFactory: SocketFactory = (url, token) => io(url, {
    path: '/socket.io/',
    transports: ['websocket', 'polling'],
    reconnection: true,
    auth: token ? { token } : undefined
});

export class PoolClient {
    readonly apiUrl: string;
    readonly apiBase: string;
    private token: string | null;
    private readonly email: string | null;
    private readonly password: string | null;
    private readonly fetchImpl: typeof fetch;
    private readonly socketFactory: SocketFactory;
    private socket: Socket | null = null;

    constructor(options: PoolClientOptions) {
        this.apiUrl = options.apiUrl.replace(/\/$/, '');
        this.apiBase = options.apiBase.startsWith('/') ? options.apiBase : `/${options.apiBase}`;
        this.token = options.token ?? null;
        this.email = options.email ?? null;
        this.password = options.password ?? null;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    }

    get authToken() {
        return this.token;
    }

    /** ensures a control-capable token is available */
    async ensureAuth(): Promise<string> {
        if (this.token) {
            return this.token;
        }
        if (!this.email || !this.password) {
            throw new Error('no Matter token or login credentials');
        }
        const result = await this.request('POST', '/users/login', {
            body: { email: this.email, password: this.password },
            auth: false
        });
        if (result.status !== 200 || !result.body || typeof (result.body as { token?: unknown }).token !== 'string') {
            throw new Error(`login failed (${result.status}): ${result.text}`);
        }
        this.token = (result.body as { token: string }).token;
        return this.token;
    }

    /** forgets a session invalidated by restoring the database, when this client can sign in again */
    forgetRestoredSession(): void {
        if (this.email && this.password) {
            this.token = null;
        }
    }

    async getStatus(): Promise<Reading[]> {
        const result = await this.request('GET', '/status');
        if (result.status !== 200) {
            throw new Error(`GET /status failed (${result.status}): ${result.text}`);
        }
        return result.body as Reading[];
    }

    async getTasks(): Promise<TasksState> {
        const result = await this.request('GET', '/tasks');
        if (result.status !== 200) {
            throw new Error(`GET /tasks failed (${result.status}): ${result.text}`);
        }
        return result.body as TasksState;
    }

    async setTask(task: 'pool' | 'spaParty', on: boolean): Promise<TasksState> {
        await this.ensureAuth();
        const result = await this.request('PUT', `/tasks/${task}`, { body: { on } });
        if (result.status !== 200 && result.status !== 409) {
            throw new Error(`PUT /tasks/${task} failed (${result.status}): ${result.text}`);
        }
        return result.body as TasksState;
    }

    async setSpaPreheat(on: boolean, readyAt?: string): Promise<TasksState> {
        await this.ensureAuth();
        const body: { on: boolean; readyAt?: string } = { on };
        if (on && readyAt) {
            body.readyAt = readyAt;
        }
        const result = await this.request('PUT', '/tasks/spaPreheat', { body });
        if (result.status !== 200 && result.status !== 409) {
            throw new Error(`PUT /tasks/spaPreheat failed (${result.status}): ${result.text}`);
        }
        return result.body as TasksState;
    }

    async setDevice(deviceId: string, on: boolean): Promise<void> {
        await this.ensureAuth();
        const result = await this.request('PUT', `/devices/${encodeURIComponent(deviceId)}/${on}`);
        if (result.status !== 200) {
            throw new Error(`PUT /devices/${deviceId}/${on} failed (${result.status}): ${result.text}`);
        }
    }

    /** null from an older pool server without chlorinator setpoints */
    async getChlorinator(): Promise<ChlorinatorState | null> {
        const result = await this.request('GET', '/chlorinator');
        if (result.status === 404) {
            return null;
        }
        if (result.status !== 200) {
            throw new Error(`GET /chlorinator failed (${result.status}): ${result.text}`);
        }
        return result.body as ChlorinatorState;
    }

    async setChlorinator(percent: number): Promise<ChlorinatorState> {
        await this.ensureAuth();
        const result = await this.request('PUT', `/chlorinator/setpoint/${percent}`);
        if (result.status !== 200) {
            throw new Error(`PUT /chlorinator/setpoint/${percent} failed (${result.status}): ${result.text}`);
        }
        return result.body as ChlorinatorState;
    }

    /** socket.io live updates; returns a disconnect function */
    connectLive(handlers: LiveHandlers): () => void {
        if (this.socket) {
            this.socket.disconnect();
        }
        const socket = this.socketFactory(this.apiUrl, this.token);
        this.socket = socket;
        socket.on('connect', () => handlers.onConnect?.());
        socket.on('disconnect', () => handlers.onDisconnect?.());
        socket.on('readings', (payload: { readings?: Reading[] } | Reading[]) => {
            const readings = Array.isArray(payload) ? payload : payload?.readings;
            if (readings?.length) {
                handlers.onReadings?.(readings);
            }
        });
        socket.on('tasks', (payload: TasksState) => {
            if (payload) {
                handlers.onTasks?.(payload);
            }
        });
        socket.on('chlorinator', (payload: ChlorinatorState) => {
            if (payload) {
                handlers.onChlorinator?.(payload);
            }
        });
        return () => {
            socket.disconnect();
            if (this.socket === socket) {
                this.socket = null;
            }
        };
    }

    async request(
        method: string,
        route: string,
        { body, auth = true }: { body?: unknown; auth?: boolean } = {}
    ): Promise<{ status: number; body: Json; text: string }> {
        const headers: Record<string, string> = {};
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
        }
        if (auth) {
            const token = await this.ensureAuth();
            headers['x-auth'] = token;
        }
        const response = await this.fetchImpl(`${this.apiUrl}${this.apiBase}${route}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await response.text();
        let parsed: Json = null;
        if (text) {
            try {
                parsed = JSON.parse(text) as Json;
            } catch {
                parsed = null;
            }
        }
        return { status: response.status, body: parsed, text };
    }
}

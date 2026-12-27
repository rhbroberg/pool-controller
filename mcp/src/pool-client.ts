// Thin client for the pool REST API. Reads and writes reuse the same x-auth
// token and scopes the apps already use.

export type Json = Record<string, unknown> | unknown[] | string | number | boolean | null;

export type PoolClientOptions = {
    apiUrl: string;
    apiBase: string;
    token?: string | null;
    email?: string | null;
    password?: string | null;
    fetchImpl?: typeof fetch;
};

export class PoolApiError extends Error {
    readonly status: number;
    readonly body: Json;
    readonly text: string;

    constructor(method: string, route: string, status: number, body: Json, text: string) {
        super(`${method} ${route} failed (${status}): ${text || 'no body'}`);
        this.name = 'PoolApiError';
        this.status = status;
        this.body = body;
        this.text = text;
    }
}

type RequestOptions = {
    body?: unknown;
    auth?: boolean;
    query?: Record<string, string | number | boolean | string[] | undefined>;
    ok?: number[];
};

const encodeQuery = (query: RequestOptions['query']): string => {
    if (!query) {
        return '';
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined) {
            continue;
        }
        params.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    const encoded = params.toString();
    return encoded ? `?${encoded}` : '';
};

export class PoolClient {
    readonly apiUrl: string;
    readonly apiBase: string;
    private token: string | null;
    private readonly email: string | null;
    private readonly password: string | null;
    private readonly fetchImpl: typeof fetch;

    constructor(options: PoolClientOptions) {
        this.apiUrl = options.apiUrl.replace(/\/$/, '');
        this.apiBase = options.apiBase.startsWith('/') ? options.apiBase : `/${options.apiBase}`;
        this.token = options.token ?? null;
        this.email = options.email ?? null;
        this.password = options.password ?? null;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    get authToken() {
        return this.token;
    }

    async ensureAuth(): Promise<string> {
        if (this.token) {
            return this.token;
        }
        if (!this.email || !this.password) {
            throw new Error('no MCP pool token or login credentials');
        }
        const result = await this.request('POST', '/users/login', {
            body: { email: this.email, password: this.password },
            auth: false
        });
        if (result.status !== 200 || !result.body || typeof result.body !== 'object' || Array.isArray(result.body)
            || typeof (result.body as { token?: unknown }).token !== 'string') {
            throw new Error(`login failed (${result.status}): ${result.text}`);
        }
        this.token = (result.body as { token: string }).token;
        return this.token;
    }

    async get(route: string, query?: RequestOptions['query'], ok: number[] = [200]): Promise<Json> {
        return this.json('GET', route, { query, ok });
    }

    async put(route: string, body?: unknown, ok: number[] = [200]): Promise<Json> {
        await this.ensureAuth();
        return this.json('PUT', route, { body, ok });
    }

    async json(method: string, route: string, options: RequestOptions = {}): Promise<Json> {
        const result = await this.request(method, route, options);
        const allowed = options.ok ?? [200];
        if (!allowed.includes(result.status)) {
            throw new PoolApiError(method, route, result.status, result.body, result.text);
        }
        return result.body;
    }

    /** forgets a session invalidated by restoring the database, when this client can sign in again */
    forgetRestoredSession(): void {
        if (this.email && this.password) {
            this.token = null;
        }
    }

    async transferBackup(method: 'GET' | 'POST', route: string, data?: Uint8Array): Promise<Buffer> {
        const headers: Record<string, string> = { 'x-auth': await this.ensureAuth() };
        if (data) {
            headers['Content-Type'] = 'application/octet-stream';
        }
        const response = await this.fetchImpl(`${this.apiUrl}${this.apiBase}${route}`, {
            method,
            headers,
            body: data ? new Uint8Array(data) : undefined
        });
        const result = Buffer.from(await response.arrayBuffer());
        if (!response.ok) {
            const text = result.toString('utf8');
            let body: Json = text || null;
            try {
                body = JSON.parse(text) as Json;
            } catch {
                // keep the response text
            }
            throw new PoolApiError(method, route, response.status, body, text);
        }
        return result;
    }

    async request(
        method: string,
        route: string,
        { body, auth = true, query }: RequestOptions = {}
    ): Promise<{ status: number; body: Json; text: string }> {
        const headers: Record<string, string> = {};
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
        }
        if (auth) {
            headers['x-auth'] = await this.ensureAuth();
        }
        const response = await this.fetchImpl(
            `${this.apiUrl}${this.apiBase}${route}${encodeQuery(query)}`,
            {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body)
            }
        );
        const text = await response.text();
        let parsed: Json = null;
        if (text) {
            try {
                parsed = JSON.parse(text) as Json;
            } catch {
                parsed = text;
            }
        }
        return { status: response.status, body: parsed, text };
    }
}

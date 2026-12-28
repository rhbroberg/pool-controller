import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, Client } from '../public/js/api.js';
import { mountServerLogs } from '../public/js/views/server-logs.js';
import { mountMaintenance } from '../public/js/views/maintenance.js';

class FakeNode {
    nodeType = 1;
    nodeName: string;
    parent: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(event: any) => void>>();
    data = '';
    value: any;
    get disabled() {
        return this.attrs.has('disabled');
    }
    set disabled(value: boolean) {
        if (value) {
            this.attrs.set('disabled', '');
        } else {
            this.attrs.delete('disabled');
        }
    }
    isConnected = true;

    constructor(name: string, type = 1) {
        this.nodeName = name.toUpperCase();
        this.nodeType = type;
    }
    get attributes() {
        return [...this.attrs].map(([name, value]) => ({ name, value }));
    }
    get lastChild() {
        return this.childNodes[this.childNodes.length - 1];
    }
    setAttribute(name: string, value: string) {
        this.attrs.set(name, String(value));
    }
    getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
    }
    hasAttribute(name: string) {
        return this.attrs.has(name);
    }
    removeAttribute(name: string) {
        this.attrs.delete(name);
    }
    appendChild(child: FakeNode) {
        child.remove();
        child.parent = this;
        this.childNodes.push(child);
        return child;
    }
    replaceChild(next: FakeNode, old: FakeNode) {
        next.remove();
        const index = this.childNodes.indexOf(old);
        this.childNodes[index] = next;
        next.parent = this;
        old.parent = null;
    }
    remove() {
        if (this.parent) {
            this.parent.childNodes = this.parent.childNodes.filter((child) => child !== this);
            this.parent = null;
        }
    }
    addEventListener(type: string, listener: (event: any) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
    }
    dispatch(type: string, extra: any = {}) {
        const event = { type, target: this, preventDefault() {}, ...extra };
        for (const listener of this.listeners.get(type) || []) {
            listener(event);
        }
    }
    click() {
        if (!this.disabled) {
            this.dispatch('click');
        }
    }
    showModal() {
        this.setAttribute('open', '');
    }
    close() {
        this.removeAttribute('open');
    }
    querySelectorAll(): FakeNode[] {
        return this.childNodes.flatMap((child) => [child, ...child.querySelectorAll()]);
    }
    get textContent(): string {
        return this.nodeType === 3 ? this.data : this.childNodes.map((child) => child.textContent).join('');
    }
}


const g = globalThis as any;
const saved: Record<string, any> = {};
let body: FakeNode;
let unmount: (() => void) | undefined;

const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const all = (root: FakeNode) => [root, ...root.querySelectorAll()];
function find(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    return all(root).find(predicate);
}
function required(node: FakeNode | undefined, what: string): FakeNode {
    assert.ok(node, `missing ${what}`);
    return node;
}
const button = (root: FakeNode, label: string) => required(find(root, (node) =>
    node.nodeName === 'BUTTON' && (node.getAttribute('aria-label') === label || node.textContent === label)), label);
const byId = (root: FakeNode, id: string) => required(find(root, (node) => node.getAttribute('id') === id), id);
const toggle = (root: FakeNode, label: string): any => required(
    find(required(find(root, (node) => node.nodeName === 'LABEL' && node.textContent === label), label),
        (node) => node.nodeName === 'INPUT'), label);
const logList = (root: FakeNode): any => required(find(root, (node) =>
    node.getAttribute('aria-label') === 'Server log entries'), 'log list');
const shown = (root: FakeNode) => all(root)
    .filter((node) => node.getAttribute('class') === 'server-log-message')
    .map((node) => node.textContent);

const entry = (id: number, message: string, level = 'info') => ({
    id: String(id), timestamp: '2026-12-27T12:00:00.000Z', level, message
});

async function setup(role = 'admin', maintenance = false) {
    const listeners = new Set<() => void>();
    const state = {
        requests: [] as any[],
        writes: [] as any[],
        rotation: { maxSizeMB: 5, maxFiles: 5, minimumSizeMB: 1, maximumSizeMB: 100, minimumFiles: 1, maximumFiles: 20 },
        fail: null as Error | null,
        followEntries: [] as any[],
        gate: null as Promise<void> | null
    };
    const store: any = {
        isAdmin: role === 'admin',
        credentials: { token: 'tok', role },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        notify() { listeners.forEach((listener) => listener()); },
        serverSettings: async () => null,
        maintenanceJobs: async () => [],
        client: { fetchHeatingModel: async () => ({ model: null }) }
    };
    const client: any = {
        async fetchServerLogs(token: string, query: any) {
            state.requests.push({ token, ...query });
            if (state.gate) {
                await state.gate;
            }
            if (state.fail) {
                throw state.fail;
            }
            if (query.after) {
                const entries = state.followEntries;
                state.followEntries = [];
                return { entries, next: null, follow: entries.length ? entries[0].id : query.after, hasMore: false, reset: false };
            }
            if (query.before) {
                return { entries: [entry(1, 'oldest entry')], next: null, follow: '3', hasMore: false, reset: false };
            }
            if (query.search || query.levels?.length) {
                return { entries: [entry(3, 'filtered pump warning', 'warn')], next: null, follow: '3', hasMore: false, reset: false };
            }
            return {
                entries: [entry(3, 'newest entry', 'error'), entry(2, 'middle entry', 'warn')],
                next: '2', follow: '3', hasMore: false, reset: false
            };
        },
        async fetchServerLogRotation() {
            return { ...state.rotation };
        },
        async updateServerLogRotation(changes: any, token: string) {
            state.writes.push({ changes, token });
            state.rotation = { ...state.rotation, ...changes };
            return { ...state.rotation };
        },
        fetchSignInChoices: async () => null,
        listRequests: async () => []
    };
    const root = new FakeNode('div');
    body.appendChild(root);
    const app = { store, client, poolName: () => 'Pool' };
    unmount = maintenance ? mountMaintenance(root, app) : mountServerLogs(root, app);
    await wait();
    return { root, state, store, client };
}

describe('web server logs', () => {
    before(() => {
        for (const key of ['Node', 'document', 'window']) {
            saved[key] = g[key];
        }
        g.Node = FakeNode;
    });

    beforeEach(() => {
        body = new FakeNode('body');
        g.window = new EventTarget();
        g.document = {
            body, title: '', activeElement: null,
            createElement: (name: string) => new FakeNode(name),
            createElementNS: (_ns: string, name: string) => new FakeNode(name),
            createTextNode: (text: string) => {
                const node = new FakeNode('#text', 3);
                node.data = text;
                return node;
            }
        };
    });

    afterEach(async () => {
        unmount?.();
        unmount = undefined;
        await wait();
    });

    after(() => {
        for (const key of ['Node', 'document', 'window']) {
            if (saved[key] === undefined) {
                delete g[key];
            } else {
                g[key] = saved[key];
            }
        }
    });

    it('links to server logs from Maintenance only for administrators', async () => {
        const admin = await setup('admin', true);
        assert.ok(find(admin.root, (node) => node.getAttribute('href') === '#/maintenance/logs'));
        unmount?.();
        for (const role of ['viewer', 'user']) {
            const other = await setup(role, true);
            assert.equal(find(other.root, (node) => node.getAttribute('href') === '#/maintenance/logs'), undefined);
            unmount?.();
        }
    });

    it('loads older logs in batches when scrolling or pressing the button', async () => {
        const ui = await setup();
        assert.deepEqual(shown(ui.root), ['newest entry', 'middle entry']);
        assert.equal(ui.state.requests.length, 1);
        assert.equal(ui.state.requests[0].limit, 50);

        const list = logList(ui.root);
        Object.assign(list, { scrollTop: 0, clientHeight: 100, scrollHeight: 1000 });
        list.dispatch('scroll');
        await wait();
        assert.equal(ui.state.requests.length, 1);

        list.scrollTop = 880;
        list.dispatch('scroll');
        await wait();
        assert.equal(ui.state.requests[1].before, '2');
        assert.deepEqual(shown(ui.root), ['newest entry', 'middle entry', 'oldest entry']);
        assert.match(ui.root.textContent, /Beginning of retained logs/);

        button(ui.root, 'Refresh').click();
        await wait();
        button(ui.root, 'Load Older Logs').click();
        await wait();
        assert.deepEqual(shown(ui.root), ['newest entry', 'middle entry', 'oldest entry']);
    });

    it('combines search text and selected log levels', async () => {
        const ui = await setup();
        const input: any = byId(ui.root, 'server-log-search');
        input.value = 'pump';
        input.dispatch('input');
        await wait(350);
        assert.equal(ui.state.requests.at(-1).search, 'pump');

        button(ui.root, 'WARN').click();
        await wait();
        button(ui.root, 'ERROR').click();
        await wait();
        assert.deepEqual(ui.state.requests.at(-1).levels, ['warn', 'error']);
        assert.equal(ui.state.requests.at(-1).search, 'pump');

        button(ui.root, 'All Levels').click();
        await wait();
        assert.deepEqual(ui.state.requests.at(-1).levels, []);
    });

    it('shows each entry as a timestamp, level and message on one line', async () => {
        const ui = await setup();
        const rows = all(ui.root).filter((node) => node.nodeName === 'LI');
        assert.equal(rows[0].textContent, '2026-12-27T12:00:00.000Z ERROR newest entry');
        assert.equal(rows[1].textContent, '2026-12-27T12:00:00.000Z WARN middle entry');

        ui.state.followEntries = [entry(4, 'first line\r\nsecond line\nthird line', 'error')];
        const follow = toggle(ui.root, 'Follow');
        follow.checked = true;
        follow.dispatch('change');
        await wait();
        assert.equal(shown(ui.root)[0], 'first line second line third line');
    });

    it('starts with plain text and turns colors on and off', async () => {
        const ui = await setup();
        const colors = toggle(ui.root, 'Color Code');
        assert.equal(colors.checked, false);
        assert.equal(toggle(ui.root, 'Follow').checked, false);
        assert.doesNotMatch(logList(ui.root).getAttribute('class'), /colored/);

        colors.checked = true;
        colors.dispatch('change');
        await wait();
        assert.match(logList(ui.root).getAttribute('class'), /colored/);

        colors.checked = false;
        colors.dispatch('change');
        await wait();
        assert.doesNotMatch(logList(ui.root).getAttribute('class'), /colored/);
    });

    it('follows new entries and stops when turned off or when leaving the page', async () => {
        const ui = await setup();
        ui.state.followEntries = [entry(4, 'new live entry')];
        const follow = toggle(ui.root, 'Follow');
        follow.checked = true;
        follow.dispatch('change');
        await wait();
        assert.equal(ui.state.requests.at(-1).after, '3');
        assert.deepEqual(shown(ui.root), ['new live entry', 'newest entry', 'middle entry']);

        follow.checked = false;
        follow.dispatch('change');
        const count = ui.state.requests.length;
        await wait(2100);
        assert.equal(ui.state.requests.length, count);

        follow.checked = true;
        follow.dispatch('change');
        await wait();
        assert.equal(ui.state.requests.at(-1).after, '4');
        unmount?.();
        unmount = undefined;
        const stopped = ui.state.requests.length;
        await wait(2100);
        assert.equal(ui.state.requests.length, stopped);
    });

    it('keeps following when the administrator scrolls back and loads older logs', async () => {
        const ui = await setup();
        const follow = toggle(ui.root, 'Follow');
        follow.checked = true;
        follow.dispatch('change');
        await wait();
        const list = logList(ui.root);
        Object.assign(list, { scrollTop: 100, scrollLeft: 50, clientHeight: 100, scrollHeight: 1000 });
        list.dispatch('scroll');
        await wait();
        assert.equal(toggle(ui.root, 'Follow').checked, true);

        list.scrollTop = 900;
        list.dispatch('scroll');
        await wait();
        assert.equal(ui.state.requests.at(-1).before, '2');
        assert.deepEqual(shown(ui.root), ['newest entry', 'middle entry', 'oldest entry']);
        assert.equal(toggle(ui.root, 'Follow').checked, true);

        ui.state.followEntries = [entry(4, 'new live entry')];
        await wait(2100);
        assert.deepEqual(shown(ui.root), ['new live entry', 'newest entry', 'middle entry', 'oldest entry']);
        assert.equal(toggle(ui.root, 'Follow').checked, true);
        assert.equal(list.scrollTop, 900);
    });

    it('saves rotation settings and confirms reducing retained logs', async () => {
        const ui = await setup();
        const size: any = byId(ui.root, 'server-log-size');
        const files: any = byId(ui.root, 'server-log-files');
        size.value = '0';
        size.dispatch('input');
        await wait();
        assert.equal(button(ui.root, 'Save Rotation').disabled, true);

        size.value = '10';
        size.dispatch('input');
        files.value = '8';
        files.dispatch('input');
        await wait();
        button(ui.root, 'Save Rotation').click();
        await wait();
        assert.deepEqual(ui.state.writes, [{ changes: { maxSizeMB: 10, maxFiles: 8 }, token: 'tok' }]);
        assert.match(ui.root.textContent, /Log rotation saved/);

        files.value = '2';
        files.dispatch('input');
        await wait();
        button(ui.root, 'Save Rotation').click();
        await wait();
        assert.equal(ui.state.writes.length, 1);
        const dialog = required(body.childNodes.find((node) => node.nodeName === 'DIALOG'), 'confirmation');
        button(dialog, 'Save').click();
        await wait();
        assert.deepEqual(ui.state.writes[1].changes, { maxSizeMB: 10, maxFiles: 2 });
    });

    it('ignores responses for filters that have since changed', async () => {
        const ui = await setup();
        let release!: () => void;
        ui.state.gate = new Promise<void>((resolve) => { release = resolve; });
        button(ui.root, 'Refresh').click();
        await wait();
        ui.state.gate = null;
        button(ui.root, 'WARN').click();
        await wait();
        release();
        await wait();
        assert.deepEqual(shown(ui.root), ['filtered pump warning']);
    });

    it('shows errors and lets the administrator retry', async () => {
        const ui = await setup();
        ui.state.fail = new Error('server unavailable');
        button(ui.root, 'Refresh').click();
        await wait();
        assert.match(ui.root.textContent, /server unavailable/i);
        ui.state.fail = null;
        button(ui.root, 'Retry').click();
        await wait();
        assert.deepEqual(shown(ui.root), ['newest entry', 'middle entry']);
    });

    it('denies non-administrators and clears logs when access is lost', async () => {
        for (const role of ['viewer', 'user']) {
            const ui = await setup(role);
            assert.equal(ui.state.requests.length, 0);
            assert.match(ui.root.textContent, /Administrator Access Required/);
            unmount?.();
        }

        const ui = await setup();
        ui.store.isAdmin = false;
        ui.store.notify();
        await wait();
        assert.deepEqual(shown(ui.root), []);
        assert.match(ui.root.textContent, /Administrator Access Required/);

        ui.store.isAdmin = true;
        ui.store.notify();
        await wait();
        assert.equal(shown(ui.root).length, 2);
        ui.state.fail = new ApiError('server', { status: 403, message: 'forbidden' });
        button(ui.root, 'Refresh').click();
        await wait();
        assert.deepEqual(shown(ui.root), []);
        assert.match(ui.root.textContent, /Administrator Access Required/);
    });

    it('sends log queries and rotation changes through the API client', async () => {
        const requests: any[] = [];
        const client = new Client('http://pool', (async (url: any, init: any) => {
            requests.push({ url: String(url), init });
            return new Response(JSON.stringify({ entries: [] }), { status: 200 });
        }) as typeof fetch);
        await client.fetchServerLogs('tok', { limit: 50, before: '12', search: 'pump & filter', levels: ['warn', 'error'] });
        await client.fetchServerLogs('tok', { after: '20' });
        await client.fetchServerLogRotation('tok');
        await client.updateServerLogRotation({ maxSizeMB: 2, maxFiles: 3 }, 'tok');

        const first = new URL(requests[0].url);
        assert.equal(first.pathname, '/rhbroberg/pool-api/1.0.0/maintenance/logs');
        assert.equal(first.searchParams.get('before'), '12');
        assert.equal(first.searchParams.get('search'), 'pump & filter');
        assert.equal(first.searchParams.get('levels'), 'warn,error');
        assert.equal(requests[0].init.headers['x-auth'], 'tok');
        assert.equal(new URL(requests[1].url).searchParams.get('after'), '20');
        assert.match(requests[2].url, /maintenance\/logs\/rotation$/);
        assert.equal(requests[3].init.method, 'PUT');
        assert.deepEqual(JSON.parse(requests[3].init.body), { maxSizeMB: 2, maxFiles: 3 });
    });
});

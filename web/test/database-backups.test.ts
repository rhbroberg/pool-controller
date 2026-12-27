import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, Client } from '../public/js/api.js';
import { mountDatabaseBackups } from '../public/js/views/database-backups.js';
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
const byId = (root: FakeNode, id: string): any => required(find(root, (node) => node.getAttribute('id') === id), id);
const dialog = () => body.childNodes.find((node) => node.nodeName === 'DIALOG');

const backup = (n: number) => ({
    id: `pool-backup-${n}.ndjson.gz`,
    createdAt: `2026-12-${String(20 + n).padStart(2, '0')}T09:00:00.000Z`,
    kind: n === 1 ? 'manual' : 'scheduled',
    sizeBytes: 2048 * n
});

async function setup(role = 'admin', maintenance = false, empty = false) {
    const listeners = new Set<() => void>();
    const state: any = {
        calls: [] as any[],
        fail: null as Error | null,
        signInRequired: false,
        gate: null as Promise<void> | null,
        data: {
            settings: { scheduled: true, time: '04:00', keep: 14, timeZone: 'America/New_York', minimumKeep: 1, maximumKeep: 365 },
            nextRunAt: '2026-12-28T09:00:00.000Z',
            running: null,
            lastError: null,
            backups: empty ? [] : [backup(2), backup(1)]
        }
    };
    const store: any = {
        isAdmin: role === 'admin',
        credentials: { token: 'tok', role },
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        notify() { listeners.forEach((listener) => listener()); },
        expire() {
            state.expired = true;
            store.credentials = null;
            store.isAdmin = false;
            store.notify();
        },
        refresh: async () => { state.refreshed = true; },
        serverSettings: async () => null,
        maintenanceJobs: async () => [],
        client: { fetchHeatingModel: async () => ({ model: null }) }
    };
    const call = async (name: string, args: any[]) => {
        state.calls.push({ name, args });
        if (state.gate) await state.gate;
        if (state.fail) throw state.fail;
    };
    const client: any = {
        async fetchDatabaseBackups(token: string) {
            await call('fetch', [token]);
            return structuredClone(state.data);
        },
        async createDatabaseBackup(token: string) {
            await call('create', [token]);
            state.data.backups.unshift(backup(3));
            return { backup: backup(3), removed: [] };
        },
        async updateDatabaseBackupSettings(changes: any, token: string) {
            await call('settings', [changes, token]);
            Object.assign(state.data.settings, changes);
            state.data.backups = state.data.backups.slice(0, changes.keep);
            state.data.nextRunAt = changes.scheduled ? '2026-12-28T10:30:00.000Z' : null;
            return structuredClone(state.data);
        },
        async restoreDatabaseBackup(id: string, token: string) {
            await call('restore', [id, token]);
            return { signInRequired: state.signInRequired };
        },
        async restoreUploadedDatabaseBackup(file: any, token: string) {
            await call('upload', [file, token]);
            return { signInRequired: state.signInRequired };
        },
        async downloadDatabaseBackup(id: string, token: string) {
            await call('download', [id, token]);
            return new Blob(['backup']);
        },
        fetchSignInChoices: async () => null,
        listRequests: async () => []
    };
    const root = new FakeNode('div');
    body.appendChild(root);
    const app = { store, client, poolName: () => 'Pool' };
    unmount = maintenance ? mountMaintenance(root, app) : mountDatabaseBackups(root, app);
    await wait();
    return { root, state, store, client };
}

const calls = (state: any, name: string) => state.calls.filter((call: any) => call.name === name);
async function change(root: FakeNode, id: string, value: any, event = 'input') {
    const element = byId(root, id);
    element.value = value;
    element.dispatch(event);
    await wait();
}

describe('web database backups', () => {
    before(() => {
        for (const key of ['Node', 'document', 'window']) saved[key] = g[key];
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
            if (saved[key] === undefined) delete g[key];
            else g[key] = saved[key];
        }
    });

    it('shows database backups in Maintenance only to administrators', async () => {
        const admin = await setup('admin', true);
        assert.ok(find(admin.root, (node) => node.getAttribute('href') === '#/maintenance/backups'));
        unmount?.();
        for (const role of ['viewer', 'user']) {
            const menu = await setup(role, true);
            assert.equal(find(menu.root, (node) => node.getAttribute('href') === '#/maintenance/backups'), undefined);
            unmount?.();
            const direct = await setup(role);
            assert.match(direct.root.textContent, /Administrator Access Required/);
            assert.equal(direct.state.calls.length, 0);
            unmount?.();
        }
    });

    it('lists backups and creates a new one', async () => {
        const ui = await setup();
        assert.match(ui.root.textContent, /Saved Backups \(2\)/);
        assert.equal(byId(ui.root, 'database-backup-time').value, '04:00');
        assert.equal(byId(ui.root, 'database-backup-keep').value, '14');
        button(ui.root, 'Backup Now').click();
        await wait();
        assert.deepEqual(calls(ui.state, 'create')[0].args, ['tok']);
        assert.match(ui.root.textContent, /Backup created/);
        assert.match(ui.root.textContent, /Saved Backups \(3\)/);
    });

    it('shows an empty list and still allows restoring a local file', async () => {
        const ui = await setup('admin', false, true);
        assert.match(ui.root.textContent, /No backups yet/);
        assert.equal(button(ui.root, 'Restore Now').disabled, true);
        const source = required(find(ui.root, (node) => node.getAttribute('aria-label') === 'Restore from'), 'source') as any;
        source.value = 'file';
        source.dispatch('change');
        await wait();
        assert.equal(button(ui.root, 'Restore Now').disabled, true);
        const input = byId(ui.root, 'database-restore-file');
        input.files = [new File(['data'], 'saved.ndjson.gz')];
        input.dispatch('change');
        await wait();
        assert.equal(button(ui.root, 'Restore Now').disabled, false);
    });

    it('confirms restoring a selected server backup', async () => {
        const ui = await setup();
        await change(ui.root, 'database-restore-backup', backup(1).id, 'change');
        button(ui.root, 'Restore Now').click();
        await wait();
        button(required(dialog(), 'dialog'), 'Cancel').click();
        await wait();
        assert.equal(calls(ui.state, 'restore').length, 0);

        button(ui.root, 'Restore Now').click();
        await wait();
        button(required(dialog(), 'dialog'), 'Restore Now').click();
        await wait();
        assert.deepEqual(calls(ui.state, 'restore')[0].args, [backup(1).id, 'tok']);
        assert.match(ui.root.textContent, /Database restored/);
        assert.equal(ui.state.refreshed, true);
    });

    it('restores a file from this device and signs out when required', async () => {
        const ui = await setup();
        const source = required(find(ui.root, (node) => node.getAttribute('aria-label') === 'Restore from'), 'source') as any;
        source.value = 'file';
        source.dispatch('change');
        await wait();
        const file = new File(['data'], 'local.ndjson.gz');
        const input = byId(ui.root, 'database-restore-file');
        input.files = [file];
        input.dispatch('change');
        await wait();
        ui.state.signInRequired = true;
        button(ui.root, 'Restore Now').click();
        await wait();
        assert.match(required(dialog(), 'dialog').textContent, /local\.ndjson\.gz/);
        button(required(dialog(), 'dialog'), 'Restore Now').click();
        await wait();
        assert.equal(calls(ui.state, 'upload')[0].args[0], file);
        assert.equal(ui.state.expired, true);
        assert.match(ui.root.textContent, /Sign in with an account from the restored backup/);
    });

    it('validates and saves schedule and retention, confirming deleted backups', async () => {
        const ui = await setup();
        await change(ui.root, 'database-backup-keep', '0');
        assert.equal(button(ui.root, 'Save Backup Settings').disabled, true);
        await change(ui.root, 'database-backup-keep', '7');
        await change(ui.root, 'database-backup-time', '05:30');
        button(ui.root, 'Save Backup Settings').click();
        await wait();
        assert.deepEqual(calls(ui.state, 'settings')[0].args[0], { scheduled: true, time: '05:30', keep: 7 });

        const toggle = byId(ui.root, 'database-backup-scheduled');
        toggle.checked = false;
        toggle.dispatch('change');
        await change(ui.root, 'database-backup-keep', '1');
        button(ui.root, 'Save Backup Settings').click();
        await wait();
        assert.equal(calls(ui.state, 'settings').length, 1);
        button(required(dialog(), 'dialog'), 'Save').click();
        await wait();
        assert.deepEqual(calls(ui.state, 'settings')[1].args[0], { scheduled: false, time: '05:30', keep: 1 });
        assert.match(ui.root.textContent, /Saved Backups \(1\)/);
        assert.match(ui.root.textContent, /Next BackupOff/);
    });

    it('downloads a backup', async () => {
        const ui = await setup();
        const originalCreate = URL.createObjectURL;
        const originalRevoke = URL.revokeObjectURL;
        let downloaded: any;
        URL.createObjectURL = () => 'blob:backup';
        URL.revokeObjectURL = () => {};
        const create = g.document.createElement;
        g.document.createElement = (name: string) => {
            const node = create(name);
            if (name === 'a') {
                node.click = () => { downloaded = node; };
            }
            return node;
        };
        try {
            button(ui.root, 'Download').click();
            await wait();
            assert.deepEqual(calls(ui.state, 'download')[0].args, [backup(2).id, 'tok']);
            assert.equal(downloaded.download, backup(2).id);
            assert.match(ui.root.textContent, /Backup downloaded/);
        } finally {
            URL.createObjectURL = originalCreate;
            URL.revokeObjectURL = originalRevoke;
        }
    });

    it('shows errors, prevents overlapping actions and hides data when access is revoked', async () => {
        const ui = await setup();
        let release!: () => void;
        ui.state.gate = new Promise<void>((resolve) => { release = resolve; });
        ui.state.fail = new ApiError('server', { status: 500, message: 'disk full' });
        button(ui.root, 'Backup Now').click();
        await wait();
        assert.equal(button(ui.root, 'Backup Now').disabled, true);
        assert.equal(button(ui.root, 'Restore Now').disabled, true);
        release();
        await wait();
        assert.match(ui.root.textContent, /Disk full/i);

        ui.state.gate = null;
        ui.state.fail = new ApiError('server', { status: 403, message: 'forbidden' });
        button(ui.root, 'Backup Now').click();
        await wait();
        assert.match(ui.root.textContent, /Administrator Access Required/);
        assert.doesNotMatch(ui.root.textContent, /Saved Backups/);

        ui.state.fail = null;
        ui.store.isAdmin = false;
        ui.store.notify();
        await wait();
        assert.match(ui.root.textContent, /Administrator Access Required/);
    });

    it('retries after the initial load fails', async () => {
        const ui = await setup('viewer');
        ui.state.fail = new Error('unavailable');
        ui.store.isAdmin = true;
        ui.store.notify();
        await wait();
        assert.match(ui.root.textContent, /unavailable/);
        ui.state.fail = null;
        button(ui.root, 'Retry').click();
        await wait();
        assert.match(ui.root.textContent, /Saved Backups \(2\)/);
    });
});

describe('web database backup API client', () => {
    it('sends authenticated requests and transfers backup files', async () => {
        const requests: any[] = [];
        const client = new Client('', (async (url: any, init: any) => {
            requests.push({ url: String(url), ...init });
            if (String(url).endsWith('/download')) return new Response('file contents');
            return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }) as typeof fetch);

        await client.fetchDatabaseBackups('tok');
        await client.createDatabaseBackup('tok');
        await client.updateDatabaseBackupSettings({ scheduled: false, time: '03:15', keep: 4 }, 'tok');
        await client.restoreDatabaseBackup('one', 'tok');
        const file = new Blob(['uploaded']);
        await client.restoreUploadedDatabaseBackup(file, 'tok');
        const downloaded = await client.downloadDatabaseBackup('one', 'tok');

        assert.deepEqual(requests.map((r) => `${r.method} ${r.url.replace('/rhbroberg/pool-api/1.0.0/', '')}`), [
            'GET maintenance/backups',
            'POST maintenance/backups',
            'PUT maintenance/backups/settings',
            'POST maintenance/backups/restore',
            'POST maintenance/backups/upload',
            'GET maintenance/backups/one/download'
        ]);
        assert.ok(requests.every((r) => r.headers['x-auth'] === 'tok'));
        assert.deepEqual(JSON.parse(requests[2].body), { scheduled: false, time: '03:15', keep: 4 });
        assert.deepEqual(JSON.parse(requests[3].body), { id: 'one' });
        assert.equal(requests[4].headers['Content-Type'], 'application/octet-stream');
        assert.equal(requests[4].body, file);
        assert.equal(await downloaded.text(), 'file contents');
    });

    it('reports transfer errors', async () => {
        const denied = new Client('', (async () => new Response(JSON.stringify({ message: 'forbidden' }), { status: 403 })) as typeof fetch);
        await assert.rejects(denied.downloadDatabaseBackup('one', 'tok'), (error: any) => error.status === 403);
        const unauthorized = new Client('', (async () => new Response('', { status: 401 })) as typeof fetch);
        await assert.rejects(unauthorized.restoreUploadedDatabaseBackup(new Blob(['x']), 'tok'), (error: any) => error.kind === 'unauthorized');
        const offline = new Client('', (async () => { throw new Error('offline'); }) as typeof fetch);
        await assert.rejects(offline.downloadDatabaseBackup('one', 'tok'), (error: any) => error.kind === 'unreachable');
    });
});

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { StatusStore } from '../public/js/store.js';
import { ApiError, Client } from '../public/js/api.js';
import * as prefs from '../public/js/prefs.js';
import { mountEquipment } from '../public/js/views/equipment.js';
import { chlorinatorSaves } from '../public/js/views/chlorinator.js';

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
let win: EventTarget;
let unmount: (() => void) | undefined;

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const status = (setpoint: number | null, reachesController = true) => ({
    setpoint, minimum: 0, maximum: 100, step: 5, reachesController
});

function find(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    return [root, ...root.querySelectorAll()].find(predicate);
}
function required(node: FakeNode | undefined, what: string): FakeNode {
    assert.ok(node, `missing ${what}`);
    return node;
}
const dialog = () => body.childNodes.find((node) => node.nodeName === 'DIALOG');
const button = (root: FakeNode, label: string) => required(find(root, (node) =>
    node.nodeName === 'BUTTON' && (node.getAttribute('aria-label') === label || node.textContent === label)), label);

async function setup({ value = 70 as number | null, role = 'admin', supported = true, reachesController = true } = {}) {
    const state = {
        value,
        writes: [] as any[],
        toggles: [] as any[],
        fail: null as Error | null,
        gate: null as Promise<void> | null,
        active: 0,
        maxActive: 0
    };
    const client: any = {
        fetchStatus: async () => [{ name: 'superchlorinate', category: 'status', value: 0, timestamp: new Date() }],
        fetchHeating: async () => null,
        fetchTasks: async () => null,
        fetchWeather: async () => null,
        setDevice: async (...args: any[]) => {
            state.toggles.push(args);
        }
    };
    if (supported) {
        client.fetchChlorinator = async () => status(state.value, reachesController);
        client.setChlorinator = async (percent: number, token: string, keepalive = false) => {
            state.writes.push({ percent, token, keepalive });
            state.active++;
            state.maxActive = Math.max(state.maxActive, state.active);
            try {
                if (state.gate) {
                    await state.gate;
                }
                if (state.fail) {
                    throw state.fail;
                }
                state.value = percent;
                return status(percent, reachesController);
            } finally {
                state.active--;
            }
        };
    }
    prefs.write('credentials', { email: 'tester', token: 'tok', role, methods: ['password'] });
    const store = new StatusStore(client);
    await store.refresh();
    const root = new FakeNode('div');
    body.appendChild(root);
    const app = { store, poolName: () => 'Pool', onSettingsChanged: () => () => {} };
    unmount = mountEquipment(root, app);
    await tick();

    const tile = () => required(find(root, (node) => node.getAttribute('data-key') === 'superchlorinate'), 'Super Chlorinate tile');
    const sub = () => find(tile(), (node) => node.getAttribute('class') === 'tile-setpoint');
    const open = async () => {
        required(sub(), 'chlorinator button').click();
        await tick();
        return required(dialog(), 'dialog');
    };
    const shown = () => required(find(required(dialog(), 'dialog'), (node) => node.getAttribute('class') === 'stepper-value'), 'value').textContent;
    const slide = async (percent: number) => {
        const input = required(find(required(dialog(), 'dialog'), (node) => node.nodeName === 'INPUT'), 'slider');
        input.value = String(percent);
        input.dispatch('input');
        await tick();
    };
    const done = async () => {
        button(required(dialog(), 'dialog'), 'Done').click();
        await tick();
    };
    return { state, client, store, root, tile, sub, open, shown, slide, done };
}

describe('web chlorinator', () => {
    before(() => {
        for (const key of ['Node', 'document', 'window']) {
            saved[key] = g[key];
        }
        g.Node = FakeNode;
    });

    beforeEach(() => {
        body = new FakeNode('body');
        win = new EventTarget();
        g.window = win;
        g.document = {
            body,
            title: '',
            activeElement: null,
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
        await tick();
        prefs.remove('credentials');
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

    it('shows the target inside Super Chlorinate and beside the salt reading', async () => {
        const ui = await setup();
        assert.equal(ui.sub()?.textContent, '70%');
        assert.equal(ui.sub()?.getAttribute('aria-label'), 'Chlorinator Setpoint, 70%');
        assert.match(ui.root.textContent, /Chlorinator target 70%/);
        await ui.open();
        assert.equal(ui.shown(), '70%');
        assert.deepEqual(ui.state.toggles, []);
    });

    it('sends only the final value when the sheet closes', async () => {
        const ui = await setup();
        const sheet = await ui.open();
        button(sheet, 'Lower the chlorinator setpoint').click();
        await tick();
        assert.equal(ui.shown(), '65%');
        button(sheet, 'Lower the chlorinator setpoint').click();
        await tick();
        button(sheet, 'Raise the chlorinator setpoint').click();
        await tick();
        assert.equal(ui.shown(), '65%');
        assert.deepEqual(ui.state.writes, []);
        assert.equal(ui.sub()?.textContent, '70%');

        await ui.done();
        assert.deepEqual(ui.state.writes, [{ percent: 65, token: 'tok', keepalive: false }]);
        assert.equal(dialog(), undefined);
        assert.equal(ui.sub()?.textContent, '65%');
        assert.match(ui.root.textContent, /Chlorinator target 65%/);
    });

    it('limits the slider and steps to 0–100% in 5% increments', async () => {
        const ui = await setup();
        const sheet = await ui.open();
        const slider = required(find(sheet, (node) => node.nodeName === 'INPUT'), 'slider');
        assert.equal(slider.getAttribute('min'), '0');
        assert.equal(slider.getAttribute('max'), '100');
        assert.equal(slider.getAttribute('step'), '5');

        await ui.slide(0);
        assert.equal(button(sheet, 'Lower the chlorinator setpoint').disabled, true);
        assert.equal(button(sheet, 'Raise the chlorinator setpoint').disabled, false);
        await ui.done();
        assert.equal(ui.sub()?.textContent, '0%');

        const again = await ui.open();
        await ui.slide(100);
        assert.equal(button(again, 'Raise the chlorinator setpoint').disabled, true);
        await ui.done();
        assert.deepEqual(ui.state.writes.map((write) => write.percent), [0, 100]);
    });

    it('sends nothing when closed without a change or after returning to the original value', async () => {
        const ui = await setup();
        await ui.open();
        await ui.done();
        const sheet = await ui.open();
        button(sheet, 'Raise the chlorinator setpoint').click();
        await tick();
        button(sheet, 'Lower the chlorinator setpoint').click();
        await ui.done();
        assert.deepEqual(ui.state.writes, []);
    });

    for (const how of ['escape', 'hashchange', 'unmount', 'pagehide']) {
        it(`saves once on ${how}`, async () => {
            const ui = await setup();
            const sheet = await ui.open();
            await ui.slide(40);
            assert.deepEqual(ui.state.writes, []);
            if (how === 'escape') {
                sheet.dispatch('cancel');
            } else if (how === 'unmount') {
                unmount?.();
                unmount = undefined;
            } else {
                win.dispatchEvent(new Event(how));
            }
            await tick();
            if (how === 'pagehide') {
                await ui.done();
            }
            assert.deepEqual(ui.state.writes, [{ percent: 40, token: 'tok', keepalive: how === 'pagehide' }]);
        });
    }

    it('shows a pending save and combines later changes into the latest one', async () => {
        const ui = await setup();
        let release!: () => void;
        ui.state.gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        await ui.open();
        await ui.slide(60);
        await ui.done();
        assert.match(ui.tile().textContent, /saving/);
        assert.equal(ui.sub()?.textContent, '60%');

        await ui.open();
        assert.equal(ui.shown(), '60%');
        await ui.slide(50);
        await ui.done();
        await ui.open();
        await ui.slide(45);
        await ui.done();
        assert.equal(ui.state.writes.length, 1);

        release();
        await tick();
        assert.deepEqual(ui.state.writes.map((write) => write.percent), [60, 45]);
        assert.equal(ui.state.maxActive, 1);
        assert.equal(chlorinatorSaves(ui.store).pending(), undefined);
        assert.doesNotMatch(ui.tile().textContent, /saving/);
    });

    for (const role of ['viewer', 'user']) {
        it(`lets ${role} accounts see the setpoint without changing it`, async () => {
            const ui = await setup({ role });
            const sheet = await ui.open();
            assert.equal(button(sheet, 'Lower the chlorinator setpoint').disabled, true);
            assert.equal(button(sheet, 'Raise the chlorinator setpoint').disabled, true);
            assert.equal(find(sheet, (node) => node.nodeName === 'INPUT')?.disabled, true);
            assert.match(sheet.textContent, /Only an administrator can change the chlorinator setpoint/);
            await ui.slide(20);
            chlorinatorSaves(ui.store).submit(20, 'tok');
            await ui.done();
            assert.deepEqual(ui.state.writes, []);
        });
    }

    it('lets an operator start Super Chlorinate', async () => {
        const ui = await setup({ role: 'user' });
        const main = required(find(ui.tile(), (node) => node.getAttribute('class') === 'tile-main'), 'Super Chlorinate');
        assert.doesNotMatch(main.getAttribute('aria-label') || '', /locked/);
        main.click();
        await tick();
        assert.ok(dialog(), 'Super Chlorinate confirmation opens');
        assert.deepEqual(ui.state.writes, []);
    });

    it('shows unknown and server-only states', async () => {
        const ui = await setup({ value: null });
        assert.equal(ui.sub()?.textContent, '—');
        assert.match(ui.root.textContent, /Chlorinator target unknown/);
        const sheet = await ui.open();
        assert.equal(ui.shown(), '—');
        assert.match(sheet.textContent, /hasn’t read the chlorinator setpoint/);

        ui.store.receivePush('chlorinator', status(null, false));
        await tick();
        assert.match(sheet.textContent, /server keeps this setpoint itself/);
    });

    it('hides the control for servers without chlorinator support', async () => {
        const ui = await setup({ supported: false });
        assert.equal(ui.sub(), undefined);
        assert.match(ui.root.textContent, /The chlorinator’s salt over time/);
    });

    it('reports a failed save and shows the controller’s value', async () => {
        const ui = await setup();
        ui.state.fail = new ApiError('server', { status: 503, message: 'panel silent' });
        await ui.open();
        await ui.slide(30);
        await ui.done();
        await tick();
        assert.match(required(dialog(), 'error dialog').textContent, /Couldn’t save the chlorinator setpoint.*Panel silent/);
        assert.equal(ui.sub()?.textContent, '70%');
    });

    it('does not save a draft after the signed-in account changes', async () => {
        const ui = await setup();
        await ui.open();
        await ui.slide(30);
        ui.store.credentials = { ...ui.store.credentials!, token: 'another' };
        await ui.done();
        assert.deepEqual(ui.state.writes, []);
    });

    it('updates from live pushes and keeps the last value if a refresh fails', async () => {
        const ui = await setup();
        ui.store.receivePush('chlorinator', status(0));
        await tick();
        assert.equal(ui.sub()?.textContent, '0%');
        ui.client.fetchChlorinator = async () => {
            throw new Error('offline');
        };
        await ui.store.refresh();
        assert.equal(ui.store.chlorinator?.setpoint, 0);
        assert.equal(ui.store.isConnected, true);
    });

    it('uses the REST API and allows unloading requests to finish', async () => {
        const calls: any[] = [];
        const client = new Client('', (async (url: any, init: any) => {
            calls.push({ url, init });
            return new Response(JSON.stringify(status(0)), { status: 200 });
        }) as typeof fetch);
        assert.equal((await client.fetchChlorinator('tok')).setpoint, 0);
        await client.setChlorinator(0, 'tok');
        await client.setChlorinator(100, 'tok', true);
        assert.equal(calls[0].url, '/rhbroberg/pool-api/1.0.0/chlorinator');
        assert.equal(calls[0].init.method, 'GET');
        assert.equal(calls[0].init.headers['x-auth'], 'tok');
        assert.equal(calls[1].url, '/rhbroberg/pool-api/1.0.0/chlorinator/setpoint/0');
        assert.equal(calls[1].init.method, 'PUT');
        assert.equal(calls[2].url, '/rhbroberg/pool-api/1.0.0/chlorinator/setpoint/100');
        assert.equal(calls[2].init.keepalive, true);
    });
});

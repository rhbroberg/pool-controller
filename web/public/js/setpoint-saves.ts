// Saves the final setpoints after the user leaves a temperature page. Writes are serialized
// because each one can take the controller through its Settings menu.

import { h, openDialog } from './dom.js';
import { setpointOf } from './model.js';

export interface SetpointChange {
    body: string;
    device: string;
    degrees: number;
}

interface QueuedChange extends SetpointChange {
    token: string | undefined;
}

class SaveQueue {
    active: QueuedChange[] = [];
    waiting: QueuedChange[] = [];
    running = false;

    constructor(private store: any) {}

    pending(device: string, body: string): number | undefined {
        const all = [...this.active, ...this.waiting];
        for (let i = all.length - 1; i >= 0; i--) {
            if (all[i].device === device && all[i].body === body) {
                return all[i].degrees;
            }
        }
        return undefined;
    }

    value(device: string, body: string): number | undefined {
        return this.pending(device, body) ?? setpointOf(this.store.heating, device, body) ?? undefined;
    }

    isPending(body?: string, device?: string) {
        return [...this.active, ...this.waiting].some((item) =>
            (body === undefined || item.body === body) && (device === undefined || item.device === device));
    }

    private notify() {
        this.store.changed?.();
    }

    private report(errors: string[]) {
        if (!errors.length || typeof document === 'undefined') {
            return;
        }
        openDialog((close) => [
            h('div', { class: 'dialog-body' },
                h('h2', { class: 'dialog-title' }, 'Couldn’t save the setpoint'),
                ...errors.map((message) => h('p', { class: 'dialog-message' }, message))),
            h('div', { class: 'dialog-actions' },
                h('button', { class: 'button prominent', type: 'button', onClick: () => close() }, 'OK'))
        ], { className: 'confirm' });
    }

    private valid(item: QueuedChange) {
        return Boolean(this.store.canControl && this.store.credentials && this.store.credentials.token === item.token);
    }

    submit(changes: SetpointChange[], token: string | undefined, unloading = false) {
        for (const change of changes) {
            const item = { ...change, token };
            if (!this.valid(item)) {
                continue;
            }
            if (this.value(change.device, change.body) === change.degrees) {
                continue;
            }
            const waiting = this.waiting.find((entry) => entry.body === change.body && entry.device === change.device);
            if (waiting) {
                Object.assign(waiting, item);
            } else {
                this.waiting.push(item);
            }
        }

        if (unloading) {
            // The browser won't wait for sequential requests once the document goes away.
            // Send each queued setpoint now; the server itself serializes controller menu visits.
            const flush = this.waiting.filter((item) =>
                !this.active.some((active) => active.body === item.body && active.device === item.device));
            this.waiting = this.waiting.filter((item) => !flush.includes(item));
            for (const item of flush) {
                if (!this.valid(item)) {
                    continue;
                }
                if (setpointOf(this.store.heating, item.device, item.body) === item.degrees) {
                    continue;
                }
                this.active.push(item);
                const finish = () => {
                    this.active = this.active.filter((active) => active !== item);
                    this.notify();
                };
                try {
                    Promise.resolve(this.store.client.setSetpoint(item.degrees, item.device, item.body, item.token, true))
                        .catch(() => {
                            // The document is unloading.
                        })
                        .finally(finish);
                } catch {
                    finish();
                }
            }
        }

        if (!this.running && this.waiting.length) {
            this.run();
        }
        this.notify();
    }

    private async run() {
        this.running = true;
        const errors: string[] = [];
        try {
            while (this.waiting.length) {
                const item = this.waiting.shift()!;
                if (!this.valid(item)) {
                    continue;
                }
                this.active.push(item);
                try {
                    await this.store.setSetpoints({ [item.body]: item.degrees }, item.device);
                } catch (error: any) {
                    errors.push(error?.message || 'Couldn’t save the setpoint.');
                } finally {
                    this.active = this.active.filter((active) => active !== item);
                    this.notify();
                }
            }
        } finally {
            this.running = false;
            this.notify();
            this.report([...new Set(errors)]);
        }
    }
}

const queues = new WeakMap<object, SaveQueue>();

export const setpointSaves = (store: any): SaveQueue => {
    let queue = queues.get(store);
    if (!queue) {
        queue = new SaveQueue(store);
        queues.set(store, queue);
    }
    return queue;
};

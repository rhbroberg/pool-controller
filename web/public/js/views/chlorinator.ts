// The pool chlorinator's output, kept as a draft until the sheet closes because each save
// takes the controller through its Settings menu.

import { h, openDialog } from '../dom.js';
import { icon } from '../icons.js';
import { formSection, formRow, sheetHeader } from '../ui.js';
import { ApiError } from '../api.js';

interface Change {
    percent: number;
    token: string;
}

class ChlorinatorSaves {
    active: Change | null = null;
    waiting: Change | null = null;

    constructor(private store: any) {}

    pending(): number | undefined {
        return (this.waiting || this.active)?.percent;
    }

    value(): number | null {
        return this.pending() ?? this.store.chlorinator?.setpoint ?? null;
    }

    private valid(change: Change) {
        return Boolean(this.store.isAdmin && this.store.credentials?.token === change.token);
    }

    submit(percent: number, token: string | undefined, unloading = false) {
        if (!token) {
            return;
        }
        const change = { percent, token };
        if (!this.valid(change) || this.value() === percent) {
            return;
        }
        if (unloading && !this.active) {
            try {
                Promise.resolve(this.store.client.setChlorinator(percent, token, true)).catch(() => undefined);
            } catch {
                // The document is unloading.
            }
            return;
        }
        if (this.active) {
            this.waiting = change;
            this.store.changed();
            return;
        }
        this.run(change);
    }

    private async run(first: Change) {
        let next: Change | null = first;
        while (next) {
            const change: Change = next;
            this.active = change;
            this.store.changed();
            try {
                if (this.valid(change)) {
                    const result = await this.store.client.setChlorinator(change.percent, change.token);
                    if (this.store.credentials?.token === change.token) {
                        this.store.chlorinator = result;
                        this.store.pushesApplied += 1;
                    }
                }
            } catch (error: any) {
                let message = error?.message || 'Couldn’t save the chlorinator setpoint.';
                if (error instanceof ApiError && error.kind === 'unauthorized' && this.store.credentials?.token === change.token) {
                    this.store.expire();
                    message = 'Your sign-in is no longer valid. Sign in again to change setpoints.';
                } else if (error instanceof ApiError && error.status === 403) {
                    message = 'Only an administrator can change the chlorinator setpoint.';
                }
                if (this.store.credentials?.token === change.token) {
                    try {
                        this.store.chlorinator = await this.store.client.fetchChlorinator(change.token);
                    } catch {
                        // Keep the last known state until the next refresh.
                    }
                }
                openDialog((close) => [
                    h('div', { class: 'dialog-body' },
                        h('h2', { class: 'dialog-title' }, 'Couldn’t save the chlorinator setpoint'),
                        h('p', { class: 'dialog-message' }, message)),
                    h('div', { class: 'dialog-actions' },
                        h('button', { class: 'button prominent', type: 'button', onClick: () => close() }, 'OK'))
                ], { className: 'confirm' });
            }
            next = this.waiting;
            this.waiting = null;
        }
        this.active = null;
        this.store.changed();
    }
}

const queues = new WeakMap<object, ChlorinatorSaves>();

export const chlorinatorSaves = (store: any): ChlorinatorSaves => {
    let queue = queues.get(store);
    if (!queue) {
        queue = new ChlorinatorSaves(store);
        queues.set(store, queue);
    }
    return queue;
};

export const openChlorinator = (app: any, onOpen?: (close: () => void) => void) => {
    const { store } = app;
    const saves = chlorinatorSaves(store);
    let draft: number | undefined;
    let draftToken: string | undefined = store.credentials?.token;
    let closed = false;

    const value = (): number | null => draft ?? saves.value();

    const set = (next: number) => {
        if (!store.isAdmin) {
            return;
        }
        if (draft === undefined) {
            draftToken = store.credentials?.token;
        }
        draft = Math.min(100, Math.max(0, next));
        sheet.update();
    };

    const step = (direction: number) => {
        const current = value();
        if (current === null) {
            return;
        }
        set(direction > 0
            ? (Math.floor(current / 5) + 1) * 5
            : (Math.ceil(current / 5) - 1) * 5);
    };

    const commit = (unloading = false) => {
        if (draft === undefined) {
            return;
        }
        const percent = draft;
        draft = undefined;
        saves.submit(percent, draftToken, unloading);
    };

    const explanation = () => {
        const parts = ['The pool chlorinator’s normal output. Super Chlorinate runs at full output until its cycle ends.'];
        if (value() === null) {
            parts.push(store.chlorinator?.reachesController
                ? 'The server hasn’t read the chlorinator setpoint from the controller yet.'
                : 'No chlorinator setpoint has been set.');
        }
        if (store.isAdmin) {
            parts.push('Changes are saved when you close this sheet.');
        }
        if (store.chlorinator?.reachesController === false) {
            parts.push('For now the server keeps this setpoint itself; it isn’t read from or sent to the controller yet.');
        } else {
            parts.push('Saving writes the value through the controller’s Settings menu and can take up to a minute.');
        }
        if (!store.credentials) {
            parts.push('Sign in to change it.');
        } else if (!store.isAdmin) {
            parts.push('Only an administrator can change the chlorinator setpoint.');
        }
        return parts.join(' ');
    };

    const render = () => {
        const current = value();
        const disabled = !store.isAdmin;
        return [
            sheetHeader({
                title: 'Chlorinator Setpoint',
                leading: null,
                trailing: h('button', { class: 'bar-button strong', type: 'button', onClick: () => finish() }, 'Done')
            }),
            h('div', { class: 'sheet-content form' },
                formSection({ footer: explanation() },
                    formRow(
                        h('div', { class: 'row-text' }, h('span', null, 'Pool Chlorinator')),
                        h('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '12px' } },
                            h('span', { class: 'stepper-value', 'aria-live': 'polite' }, current === null ? '—' : `${current}%`),
                            h('div', { class: 'stepper', role: 'group', 'aria-label': 'Chlorinator setpoint' },
                                h('button', { type: 'button', 'aria-label': 'Lower the chlorinator setpoint', disabled: disabled || current === null || current <= 0, onClick: () => step(-1) }, icon('minus')),
                                h('button', { type: 'button', 'aria-label': 'Raise the chlorinator setpoint', disabled: disabled || current === null || current >= 100, onClick: () => step(1) }, icon('plus'))))),
                    formRow(
                        h('input', {
                            type: 'range',
                            min: 0,
                            max: 100,
                            step: 5,
                            value: current ?? 0,
                            disabled: disabled,
                            'aria-label': 'Chlorinator output',
                            'aria-valuetext': current === null ? 'Unknown' : `${current}%`,
                            style: { width: '100%', accentColor: 'var(--teal)' },
                            onInput: (event: any) => set(Number(event.target.value))
                        }))))
        ];
    };

    const sheet = openDialog(render, { className: 'sheet' });
    const unsubscribe = store.subscribe(() => sheet.update());
    const onPageHide = () => commit(true);
    const onNavigate = () => finish();

    function finish() {
        if (closed) {
            return;
        }
        closed = true;
        unsubscribe();
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('hashchange', onNavigate);
        sheet.close();
        commit();
    }

    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('hashchange', onNavigate);
    sheet.result.then(finish);
    onOpen?.(finish);
    return sheet.result;
};

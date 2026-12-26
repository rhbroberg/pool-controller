// The pool and spa setpoints for the heater or the heat pump, in a sheet over the dashboard.

import { h, openDialog } from '../dom.js';
import { icon } from '../icons.js';
import { WATER_BODIES, setpointOf } from '../model.js';
import { formSection, formRow, sheetHeader } from '../ui.js';
import { setpointSaves } from '../setpoint-saves.js';

const DEFAULT_RANGE = [65, 104];
const DEFAULT_SETPOINT = 80;

export const openSetpoints = (app: any, device: any, onOpen?: (close: () => void) => void) => {
    const { store } = app;
    const saves = setpointSaves(store);
    let drafts: Record<string, number> = {};
    let draftToken: string | undefined = store.credentials?.token;
    let closed = false;

    const valueOf = (body: any): number =>
        drafts[body.id] ?? saves.pending(device.id, body.id) ?? setpointOf(store.heating, device.id, body.id) ?? DEFAULT_SETPOINT;

    const explanation = () => {
        const parts = [`The ${device.title.toLowerCase()} heats the spa while the spa filter runs, and otherwise the pool while the filter runs in Pool or Spillover flow. Once that water reaches its setpoint it stops, and starts again when the water cools below it.`];
        if (store.canControl) {
            parts.push('Changes are saved when you close this sheet.');
        }
        if (store.heating && store.heating.setpointsReachController === false) {
            parts.push('For now the server keeps these setpoints itself; they aren’t read from or sent to the controller yet.');
        } else {
            parts.push('Saving writes each value through the controller’s Settings menu and can take up to a minute per body.');
        }
        if (!store.credentials) {
            parts.push('Sign in to change them.');
        } else if (!store.canControl) {
            parts.push('Your account can see the setpoints but not change them.');
        }
        return parts.join(' ');
    };

    const step = (body: any, delta: number, [low, high]: number[]) => {
        if (!store.canControl) {
            return;
        }
        if (!Object.keys(drafts).length) {
            draftToken = store.credentials?.token;
        }
        drafts[body.id] = Math.min(high, Math.max(low, valueOf(body) + delta));
        sheet.update();
    };

    const commit = (unloading = false) => {
        const changes = Object.entries(drafts).map(([body, degrees]) => ({ body, device: device.id, degrees }));
        drafts = {};
        if (changes.length) {
            saves.submit(changes, draftToken, unloading);
        }
    };

    const render = (close: any) => {
        const heating = store.heating;
        const range = heating ? [heating.minimum, heating.maximum] : DEFAULT_RANGE;
        const disabled = !store.canControl;
        const row = (body: any) => {
            const value = valueOf(body);
            return formRow(
                h('div', { class: 'row-text' },
                    h('span', null, body.title),
                    heating && heating.target === body.id ? h('small', null, 'Water is flowing here now') : null),
                h('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '12px' } },
                    h('span', { class: 'stepper-value', 'aria-live': 'polite' }, `${value}°F`),
                    h('div', { class: 'stepper', role: 'group', 'aria-label': `${body.title} setpoint` },
                        h('button', { type: 'button', 'aria-label': `Lower the ${body.title.toLowerCase()} setpoint`, disabled: disabled || value <= range[0], onClick: () => step(body, -1, range) }, icon('minus')),
                        h('button', { type: 'button', 'aria-label': `Raise the ${body.title.toLowerCase()} setpoint`, disabled: disabled || value >= range[1], onClick: () => step(body, 1, range) }, icon('plus')))));
        };
        return [
            sheetHeader({
                title: `${device.title} Setpoints`,
                leading: null,
                trailing: h('button', { class: 'bar-button strong', type: 'button', onClick: () => finish() }, 'Done')
            }),
            h('div', { class: 'sheet-content form' },
                formSection({ footer: explanation() }, ...WATER_BODIES.map(row)))
        ];
    };

    const sheet = openDialog(render, { className: 'sheet' });
    const unsubscribe = store.subscribe(() => sheet.update());
    const onPageHide = () => commit(true);
    const onNavigate = () => finish();

    function cleanup() {
        closed = true;
        unsubscribe();
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('hashchange', onNavigate);
    }

    function finish() {
        if (closed) {
            return;
        }
        cleanup();
        sheet.close();
        commit();
    }

    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('hashchange', onNavigate);
    sheet.result.then(finish);
    onOpen?.(finish);
    return sheet.result;
};

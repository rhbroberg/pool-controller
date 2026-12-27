// Every switch the page offers, the water flow, and the heaters with their setpoints: what the
// main page showed before tasks.

import { h, confirmAction } from '../dom.js';
import { icon } from '../icons.js';
import { GROUPS, WATER_MODES, controlsIn, heatingDeviceFor, isOn, measurement, tileState, waterModeInfo } from '../model.js';
import { relative } from '../format.js';
import { topbar, spinner, renderer } from '../ui.js';
import { openSetpoints } from './setpoints.js';
import { openChlorinator, chlorinatorSaves } from './chlorinator.js';

export const accessNote = (store: any) => store.canControl
    ? null
    : h('div', { class: 'access-note span-all' }, icon('eye'), 'View only. Your account can see equipment but not change it.');

export const updateFooter = (store: any) => {
    const last = store.lastSwitchChange;
    return last ? h('div', { class: 'update-footer' }, `Equipment last changed ${relative(last)}`) : null;
};

export const mountEquipment = (root: any, app: any) => {
    const { store } = app;
    let closeSetpoints: (() => void) | null = null;

    const request = (control: any) => {
        if (!store.canControl) {
            return;
        }
        const turnOn = !store.isOn(control);
        const confirmation = turnOn ? control.confirmOn : control.confirmOff;
        if (!confirmation) {
            store.setControl(control, turnOn);
            return;
        }
        confirmAction(confirmation).then((confirmed) => {
            if (confirmed) {
                store.setControl(control, turnOn);
            }
        });
    };

    const requestWaterMode = (mode: any) => {
        if (mode.id === store.waterMode) {
            return;
        }
        confirmAction({
            title: `Switch water flow to ${mode.title}?`,
            message: `${mode.summary} The valves can take up to a minute to turn.`,
            action: `Switch to ${mode.title}`
        }).then((confirmed) => {
            if (confirmed) {
                store.setWaterMode(mode.id);
            }
        });
    };

    /**
     * one piece of equipment: outlined in its colour while the controller reports it on, and
     * filled while it's running. For the heater and heat pump those differ: on is enabled,
     * running is producing heat, and a thermometer opens their setpoints.
     **/
    const tile = (control: any) => {
        const on = store.isOn(control);
        const pending = store.pendingState(control.name);
        const heating = store.heatingFor(control);
        const filter = store.reading('filter');
        const spaFilter = store.reading('aux14');
        const circulating = filter || spaFilter ? isOn(filter) || isOn(spaFilter) : undefined;
        const state = tileState(control, on, pending, heating, circulating);
        const device = heatingDeviceFor(control.name);
        const chlorinator = control.name === 'superchlorinate' && store.chlorinator ? chlorinatorSaves(store) : null;
        const chlorinatorValue = chlorinator ? chlorinator.value() : null;
        const chlorinatorText = chlorinator
            ? chlorinatorValue === null
                ? 'Chlorinator target unknown'
                : `Chlorinator ${chlorinatorValue}%${chlorinator.pending() !== undefined ? ' · saving' : ''}`
            : null;
        const locked = !store.canControl;
        const accessibleState = chlorinatorText
            ? `${state.text}, ${chlorinatorText}`
            : state.targetSetpoint !== null && heating && heating.body
                ? `${state.text}, ${heating.body} setpoint ${state.targetSetpoint} degrees`
                : state.text;
        return h('div', {
            class: ['tile', on ? 'on' : '', state.running ? 'running' : ''],
            style: { '--tint': `var(--${control.tint})` },
            'data-key': control.name
        },
        h('button', {
            class: 'tile-main',
            type: 'button',
            disabled: pending !== undefined || !store.isConnected,
            'aria-pressed': String(on),
            'aria-label': `${control.title}: ${accessibleState}${locked ? ', locked' : ''}`,
            onClick: () => request(control)
        },
        h('span', { class: 'tile-icon' }, icon(control.icon, { filled: state.running })),
        h('span', { class: 'tile-text' },
            h('span', { class: 'tile-title' }, control.title),
            h('span', { class: 'tile-state' }, chlorinator && chlorinator.pending() !== undefined ? `${state.text} · saving` : state.text)),
        pending !== undefined ? spinner('small') : locked ? icon('lock', { className: 'tile-lock' }) : null),
        chlorinator
            ? h('button', {
                class: 'tile-setpoint',
                type: 'button',
                title: 'Chlorinator Setpoint',
                'aria-label': chlorinatorValue === null ? 'Chlorinator Setpoint' : `Chlorinator Setpoint, ${chlorinatorValue}%`,
                onClick: () => openChlorinator(app, (close) => { closeSetpoints = close; })
            }, icon('drop'), h('span', null, chlorinatorValue === null ? '—' : `${chlorinatorValue}%`))
            : device && store.heating
            ? h('button', {
                class: 'tile-setpoint',
                type: 'button',
                title: `${control.title} Setpoints`,
                'aria-label': `${control.title} Setpoints`,
                onClick: () => openSetpoints(app, device, (close) => { closeSetpoints = close; })
            }, icon('thermometer'), state.targetSetpoint !== null ? h('span', null, `${state.targetSetpoint}°`) : null)
            : null);
    };

    const tileGrid = (group: any) => h('div', { class: 'tile-grid' }, controlsIn(group).map(tile));

    /** pool, spa or spillover: shows the controller's mode and asks for the one picked */
    const waterFlow = () => {
        const current = store.waterMode;
        const pending = store.pendingWaterMode;
        const locked = !store.canControl;
        let status: any = null;
        if (pending) {
            status = `Switching to ${waterModeInfo(pending)?.title || pending}…`;
        } else if (!current) {
            status = 'Waiting for the controller';
        }
        // no segment is selected until the controller reports a mode, and the highlight moves
        // only when it reaches the one requested
        return h('div', { class: 'card water-flow', title: 'Spillover pumps pool water through the spa so it spills back into the pool.' },
            h('div', { class: 'water-flow-header' },
                icon('branch'),
                h('span', null, 'Water Flow'),
                status ? h('span', { class: 'status' }, status) : null,
                pending ? spinner('small') : locked ? icon('lock', { className: 'tile-lock' }) : null),
            h('div', { class: 'segmented', role: 'group', 'aria-label': 'Water Flow' },
                WATER_MODES.map((mode) => h('button', {
                    type: 'button',
                    'aria-pressed': String(mode.id === current),
                    disabled: locked || Boolean(pending) || !current || !store.isConnected,
                    onClick: () => requestWaterMode(mode)
                }, mode.title))));
    };

    /** the salt reading, which opens its history */
    const saltLink = () => h('a', { class: 'card panel-link', href: '#/history/salt?from=equipment' },
        h('span', { class: 'badge' }, icon('grains')),
        h('span', { class: 'text' },
            h('strong', null, 'Salt'),
            h('span', null, store.chlorinator
                ? typeof chlorinatorSaves(store).value() === 'number'
                    ? `Chlorinator target ${chlorinatorSaves(store).value()}%`
                    : 'Chlorinator target unknown'
                : 'The chlorinator’s salt over time')),
        h('span', { class: 'value' }, measurement(store.readings, 'salt').value),
        icon('chevronRight'));

    const controlSection = (group: any, ...content: any[]) => h('section', { class: 'control-section' },
        h('h2', { class: 'section-title' }, GROUPS.find((g) => g.id === group)!.title),
        h('div', { class: 'section-body' }, ...content));

    const render = () => {
        document.title = `Equipment · ${app.poolName()}`;
        return [
            topbar({ title: 'Equipment', back: '', backTitle: app.poolName() }),
            h('main', { class: 'page wide' },
                h('div', { class: 'dashboard' },
                    store.errorMessage && store.isConnected
                        ? h('div', { class: 'card error-note', role: 'alert' }, icon('warning'), store.errorMessage)
                        : null,
                    h('div', { class: ['dashboard-controls', store.isConnected ? '' : 'disabled'] },
                        accessNote(store),
                        controlSection('heating', tileGrid('heating')),
                        controlSection('circulation', waterFlow(), tileGrid('circulation')),
                        controlSection('features', tileGrid('features'), saltLink())),
                    updateFooter(store)))
        ];
    };

    const redraw = renderer(root, render);
    const unsubscribe = store.subscribe(redraw);
    redraw();
    return () => {
        closeSetpoints?.();
        unsubscribe();
    };
};

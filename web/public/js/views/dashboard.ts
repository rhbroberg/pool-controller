// The main page: the pool and spa and the tasks, with the air and today's weather in the top bar
// and the equipment, the panel's own menus, the event log and server maintenance along the bottom.

import { h } from '../dom.js';
import { icon } from '../icons.js';
import { WATER_BODIES, bodyEstimating, bodyHeating, measurement, scheduledPreheat, weatherSummary } from '../model.js';
import { relative, countdown } from '../format.js';
import { topbar, barButton, navigate, spinner, renderer } from '../ui.js';
import { accessNote, updateFooter } from './equipment.js';
import { taskSection } from './tasks.js';

import type { ConnectionState } from '../types.js';

const CONNECTION_TITLES = { connecting: 'Connecting', connected: 'Connected', disconnected: 'Offline' } satisfies Record<ConnectionState, string>;
// redraws this often so "Updated just now" and the retry countdown stay current
const TICK_MS = 1000;

export const mountDashboard = (root: any, app: any) => {
    const { store } = app;

    // MARK: pieces

    const connectionIndicator = () => {
        const connection = store.connection as ConnectionState;
        return h('span', { class: ['connection-indicator', connection], 'aria-label': `Server ${CONNECTION_TITLES[connection]}` },
            h('span', { class: 'dot' }), CONNECTION_TITLES[connection]);
    };

    const checkSystemBar = () => {
        const reason = store.checkSystemReason;
        return h('div', { class: 'check-system-bar', role: 'alert', 'aria-label': reason ? `Check system: ${reason}` : 'Check system: the controller reports a fault' },
            icon('warning'), reason ? `Check System: ${reason}` : 'Check System');
    };

    const offlineBanner = () => {
        const host = app.apiServer || 'the pool server';
        let detail: any = null;
        if (store.isLoading) {
            detail = 'Reconnecting…';
        } else if (store.nextAttempt && store.nextAttempt > new Date()) {
            detail = `Retrying in ${countdown(store.nextAttempt)}`;
        }
        return h('div', { class: 'card offline-banner', role: 'status' },
            h('div', { class: 'message' },
                icon('wifiOff'),
                h('div', null,
                    h('strong', null, `Can’t reach ${host}`),
                    store.connectionFailure ? h('div', { class: 'detail' }, store.connectionFailure) : null,
                    detail ? h('div', { class: 'detail mono' }, detail) : null)),
            h('div', { class: 'buttons' },
                store.isLoading
                    ? spinner('small')
                    : h('button', { class: 'button prominent small', type: 'button', onClick: () => store.startPolling() }, 'Retry')));
    };

    /** how old the readings are; nothing while live updates keep them current */
    const freshness = () => {
        if (!store.lastRefresh || (store.isConnected && store.isLive)) {
            return null;
        }
        const age = Date.now() - store.lastRefresh.getTime();
        const when = age < 60000 ? 'just now' : relative(store.lastRefresh);
        return h('div', { class: ['freshness', store.isConnected ? '' : 'stale'] },
            store.isConnected ? `Updated ${when}` : `Last reading ${when}`);
    };

    /** the air at the pool and today's forecast, beside the pool's name in the top bar */
    const weatherBadge = () => {
        const air = measurement(store.readings, 'ambient');
        const weather = weatherSummary(store.weather);
        const details = [`Air ${air.value}`];
        if (weather) {
            details.push(`${weather.place ? `Today in ${weather.place}` : 'Today'}: ${weather.title}, high ${weather.highLow.replace(' / ', ', low ')}`);
            if (weather.rain) details.push(weather.rain);
            if (weather.isStale) details.push('Forecast out of date');
        }
        const summary = details.filter((part): part is string => Boolean(part)).join(' · ');
        return h('span', { class: 'weather-badge', title: summary, 'aria-label': summary, role: 'img' },
            icon(weather ? weather.icon : 'thermometer', { className: `weather-icon ${weather ? weather.icon : ''}` }),
            h('span', { class: 'air' }, air.value),
            weather ? h('span', { class: ['high-low', weather.isStale ? 'dimmed' : ''] }, weather.highLow) : null);
    };

    /** where a body of water is headed and by when, or that its pump is off */
    const waterDetail = (water: any, heating: any, estimating: boolean) => {
        if (heating && heating.setpoint !== null) {
            return h('span', { class: 'water-detail', style: { '--tint': `var(--${heating.sources[0].control.tint})` } },
                h('span', { class: 'target' }, icon('target'), `${heating.setpoint}°`),
                heating.ready ? h('span', { class: 'ready' }, `by ${heating.ready}`)
                    : estimating ? h('span', { class: 'ready estimating' }, 'Estimating…') : null);
        }
        if (estimating) {
            return h('span', { class: 'water-detail' }, h('span', { class: 'ready estimating' }, 'Estimating…'));
        }
        return h('span', { class: ['water-detail', 'pump-off', water.isDimmed ? '' : 'placeholder'] }, icon('pause'), 'Pump off');
    };

    const waterColumn = (body: any) => {
        const water = measurement(store.readings, body.temperatureName);
        const heating = bodyHeating(store.heating, body.id);
        const startingPreheat = (store.pendingTasks?.spaPreheat === true && !scheduledPreheat(store.tasks))
            || store.pendingTasks?.spaParty === true;
        const estimating = bodyEstimating(store.heating, store.readings, body.id, startingPreheat);
        const sources = heating ? heating.sources : [];
        const spoken = [water.title, water.value];
        if (heating && heating.setpoint !== null) {
            spoken.push(`heading for ${heating.setpoint}°${heating.ready ? ` by ${heating.ready}` : ''}`);
        }
        if (estimating) {
            spoken.push('Estimating…');
        }
        spoken.push(...sources.map((source) => `${source.title} ${source.heating ? 'heating' : 'on'}`));
        // title opens the temperature graph; the number opens the thermostat
        return h('div', { class: 'water-column' },
            h('a', { class: 'link-title', href: `#/history/${body.id}`, title: 'Show the temperature history' },
                water.title,
                icon('chevronRight'),
                h('span', { class: 'sources' }, sources.map((source) => h('span', {
                    class: 'source',
                    style: { '--tint': `var(--${source.control!.tint})` },
                    title: `${source.title} ${source.heating ? 'heating' : 'on'}`
                }, icon(source.control!.icon, { filled: source.heating }))))),
            h('a', { class: 'water-setpoint', href: `#/thermostat/${body.id}`, title: 'Set the temperature', 'aria-label': spoken.join(', ') },
                h('span', { class: ['water-value', water.isDimmed ? 'dimmed' : ''] }, water.value),
                waterDetail(water, heating, estimating)));
    };

    const temperatureCard = () => h('div', { class: 'card temperature-card' },
        h('div', { class: 'water-columns' },
            waterColumn(WATER_BODIES[0]),
            h('div', { class: 'temperature-divider' }),
            waterColumn(WATER_BODIES[1])),
        freshness());

    /** the pages the main page opens, as a row of icons along the bottom */
    const bottomBar = () => {
        const item = (href: any, iconName: any, title: any) => h('a', { class: 'bottom-bar-item', href }, icon(iconName), h('span', null, title));
        return h('nav', { class: 'bottom-bar', 'aria-label': 'Pages' },
            h('div', { class: 'bottom-bar-items' },
                item('#/equipment', 'toggle', 'Equipment'),
                item('#/panel', 'dpad', 'Remote Menu'),
                item('#/events', 'list', 'Event Log'),
                store.isAdmin ? item('#/maintenance', 'wrench', 'Maintenance') : null));
    };

    const dashboard = () => [
        temperatureCard(),
        h('div', { class: ['dashboard-controls', store.isConnected ? '' : 'disabled'] },
            accessNote(store),
            taskSection(app)),
        updateFooter(store)
    ];

    const placeholder = () => {
        if (store.connection === 'connecting') {
            return h('div', { class: 'center-message' }, spinner('large'), 'Connecting…');
        }
        if (store.isConnected && !store.errorMessage) {
            return h('div', { class: 'center-message' }, icon('drop'), h('h2', null, 'No Readings'), 'The server hasn’t recorded any status yet.');
        }
        return null;
    };

    const render = () => {
        const name = app.poolName();
        document.title = name;
        return [
            topbar({
                title: name,
                leading: store.connection !== 'connected' ? connectionIndicator() : store.readings.length ? weatherBadge() : null,
                trailing: barButton({ label: 'Settings', iconName: 'userCircle', onClick: () => navigate('settings') })
            }),
            store.needsAttention ? checkSystemBar() : null,
            h('main', { class: ['page', 'wide', store.readings.length ? 'above-bottom-bar' : ''] },
                h('div', { class: 'dashboard' },
                    store.connection === 'disconnected' ? offlineBanner() : null,
                    store.errorMessage && store.isConnected
                        ? h('div', { class: 'card error-note', role: 'alert' }, icon('warning'), store.errorMessage)
                        : null,
                    store.readings.length ? dashboard() : placeholder())),
            store.readings.length ? bottomBar() : null
        ];
    };

    const redraw = renderer(root, render);
    const unsubscribe = store.subscribe(redraw);
    const unwatch = app.onSettingsChanged(redraw);
    const ticker = setInterval(redraw, TICK_MS);
    redraw();
    return () => {
        unsubscribe();
        unwatch();
        clearInterval(ticker);
    };
};

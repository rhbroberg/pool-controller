// How heating estimates are shown, how each body of water is timed, and the heating model in use.

import { errorMessageOf } from '../types.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { HEATING_SOURCES, WATER_BODIES, rateBasis } from '../model.js';
import { formatMonthDayYear } from '../format.js';
import { topbar, formSection, formRow, actionRow, select, spinner, renderer } from '../ui.js';

const RULE_CHOICES: Record<string, number[]> = { pool: [0.25, 0.5, 0.75, 1, 1.5, 2, 3], spa: [2, 4, 6, 10, 15, 20, 30, 40, 60] };
const PREHEAT_MARGIN_CHOICES = [0, 10, 15, 30, 45, 60];

export const mountHeatingEstimates = (root: any, app: any) => {
    const { store } = app;
    let settings: any = null;
    // the heating model in use; null until one is saved
    let heatingModel: any = null;
    let modelLoaded = false;
    let settingsError: string | undefined;
    let modelError: string | undefined;
    let loading = false;
    let saving = false;
    let active = true;
    let generation = 0;

    const load = async () => {
        if (!store.isAdmin) {
            return;
        }
        const current = ++generation;
        loading = true;
        settingsError = undefined;
        modelError = undefined;
        redraw();
        await Promise.all([
            (async () => {
                try {
                    const loaded = await store.serverSettings();
                    if (current === generation) {
                        settings = loaded;
                    }
                } catch (error) {
                    if (current === generation) {
                        settingsError = errorMessageOf(error) || 'Couldn’t read the server settings.';
                    }
                }
            })(),
            (async () => {
                try {
                    const state = await store.client.fetchHeatingModel(store.credentials.token);
                    if (current === generation) {
                        heatingModel = state.model;
                        modelLoaded = true;
                    }
                } catch (error) {
                    if (current === generation) {
                        heatingModel = null;
                        modelLoaded = false;
                        modelError = errorMessageOf(error) || 'Couldn’t read the heating model.';
                    }
                }
            })()
        ]);
        if (current === generation) {
            loading = false;
            redraw();
        }
    };

    const apply = async (changes: any) => {
        if (!store.isAdmin || saving) {
            return;
        }
        const current = generation;
        saving = true;
        settingsError = undefined;
        redraw();
        try {
            const updated = await store.updateServerSettings(changes);
            if (current === generation) {
                settings = updated;
            }
        } catch (error) {
            if (current === generation) {
                settingsError = errorMessageOf(error) || 'Couldn’t save the heating settings.';
            }
        } finally {
            if (current === generation) {
                saving = false;
                redraw();
            }
        }
    };

    const settingSelect = (label: string, value: string, options: { value: string; label: string }[], changes: (value: string) => any) => {
        const control = select({
            label,
            value,
            options,
            disabled: saving || !store.isAdmin,
            onChange: (next: string) => apply(changes(next))
        });
        // the renderer leaves a focused field alone; a failed save must still show the saved value
        control.__ref = (element: any) => {
            if (!saving && element.value !== value) {
                element.value = value;
            }
        };
        return control;
    };

    const displaySection = () => {
        if (!settings || !settings.heatingEstimateDisplay) {
            return null;
        }
        return formSection({ header: 'Display', footer: 'How every app shows when the water will be warm: the time left, or the time of day it will be ready.' },
            formRow(h('span', { class: 'label' }, 'Show Heating As'),
                settingSelect('Show Heating As', settings.heatingEstimateDisplay,
                    [
                        { value: 'remaining', label: 'Time Remaining' },
                        { value: 'readyAt', label: 'Time Ready' }
                    ],
                    (value) => ({ heatingEstimateDisplay: value }))));
    };

    const perHour = (rate: any) => `${rate}°F an hour`;

    /**
     * how each body of water is timed: each source's rate as learned from history, or the rule
     * standing in for it and why, which is set here; a server without heating rules doesn't say
     **/
    const heatingSections = () => {
        if (!settings || !settings.heatingRules) {
            return [];
        }
        const keeping = (choices: any, current: any) => [...new Set([...choices, current])].sort((a, b) => a - b);
        const minutes = (count: any) => count === 0 ? 'No margin' : count % 60 === 0 ? `${count / 60} hr` : `${count} min`;
        const footer = 'A rule stands in for what history hasn’t shown yet, and its estimates say “by rule”. A model that learns the rate takes over from it.';
        const sourceRow = (body: any, source: any) => {
            const basis = rateBasis(heatingModel, body.id, source.id);
            const caption = basis.why
                ? h('small', { class: 'warning' }, `By rule · ${basis.why}`)
                : h('small', { class: 'learned' }, 'Learned from history');
            const label = h('div', { class: 'row-text' }, h('span', null, source.title), caption);
            if (!basis.why) {
                return formRow(label, h('span', { class: 'value' }, `${Math.round(basis.learned! * 100) / 100}°F an hour`));
            }
            const current = settings.heatingRules[body.id][source.id];
            return formRow(label, settingSelect(
                `${body.title} ${source.title.toLowerCase()} rule`,
                String(current),
                keeping(RULE_CHOICES[body.id], current).map((rate) => ({ value: String(rate), label: perHour(rate) })),
                (value) => ({ heatingRules: { [body.id]: { [source.id]: Number(value) } } })
            ));
        };
        return WATER_BODIES.map((body) => {
            const rows = HEATING_SOURCES.map((source) => sourceRow(body, source));
            if (body.id === 'spa' && typeof settings.preheatMarginMinutes === 'number') {
                rows.push(formRow(h('span', { class: 'label' }, 'Preheat Starts Early By'),
                    settingSelect(
                        'Preheat starts early by',
                        String(settings.preheatMarginMinutes),
                        keeping(PREHEAT_MARGIN_CHOICES, settings.preheatMarginMinutes).map((count) => ({ value: String(count), label: minutes(count) })),
                        (value) => ({ preheatMarginMinutes: Number(value) })
                    )));
            }
            return formSection({
                header: `How the ${body.title} Is Timed`,
                footer: body.id === 'spa' ? `${footer} A spa preheat scheduled to be ready by a time starts this much earlier than it needs to.` : footer
            }, ...rows);
        });
    };

    const valueRow = (label: string, value: any) => formRow(h('span', { class: 'label' }, label), h('span', { class: 'value' }, value));
    const rate = (value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} °F/h`;

    const modelSections = () => {
        if (!modelLoaded) {
            return [];
        }
        if (!heatingModel) {
            return [formSection({ header: 'In Use Now' }, formRow(h('span', { class: 'label secondary' }, 'No model is saved yet.')))];
        }
        const bodies = WATER_BODIES.filter((body) => heatingModel.bodies && heatingModel.bodies[body.id]);
        return bodies.map((body, index) => {
            const result = heatingModel.bodies[body.id];
            const rows: any[] = [];
            if (!result.available) {
                rows.push(valueRow('Not enough to tell', result.reason || ''));
            } else {
                rows.push(valueRow('Heater', typeof result.heater === 'number' ? rate(result.heater) : 'not known'));
                if (result.heatPump) {
                    const pump = result.heatPump;
                    let value = `${rate(pump.base)} at ${Math.trunc(pump.referenceAirTemperature ?? 60)}° air`;
                    if (pump.slope > 0.0005) {
                        value += `, +${pump.slope.toLocaleString(undefined, { maximumFractionDigits: 3 })} per °F warmer`;
                    }
                    rows.push(valueRow('Heat Pump', value));
                } else {
                    rows.push(valueRow('Heat Pump', 'not known'));
                }
                if (typeof result.solar === 'number') {
                    rows.push(valueRow('Full sun', rate(result.solar)));
                }
                if (typeof result.loss === 'number') {
                    rows.push(valueRow('Heat lost to air', `${(result.loss * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}% per hour`));
                }
            }
            if (result.windows && typeof result.windows.total === 'number') {
                rows.push(valueRow('Windows', result.windows.total.toLocaleString()));
            }
            for (const note of result.notes || []) {
                rows.push(formRow(h('small', { class: 'secondary' }, note)));
            }
            const footer = index === 0 && heatingModel.createdAt && heatingModel.range
                ? `Calculated ${formatMonthDayYear(new Date(heatingModel.createdAt))} from history ${formatMonthDayYear(new Date(heatingModel.range.from))} – ${formatMonthDayYear(new Date(heatingModel.range.to))}.`
                : null;
            return formSection({ header: `${body.title} Model in Use`, footer }, ...rows);
        });
    };

    const render = () => {
        const bar = topbar({ title: 'Heating Estimates', back: 'maintenance', backTitle: 'Server Maintenance' });
        bar.setAttribute('class', 'topbar heating-estimates-bar');
        return [
            bar,
            h('main', { class: 'page heating-estimates' },
                h('div', { class: 'form' },
                    !store.isAdmin
                        ? formSection({}, formRow(h('span', null, 'Administrator Access Required')))
                        : loading
                            ? formSection({}, formRow(spinner()))
                            : [
                                displaySection(),
                                ...heatingSections(),
                                ...modelSections(),
                                settingsError ? formSection({}, h('div', { class: 'warning-line' }, icon('warning'), settingsError)) : null,
                                modelError ? formSection({}, h('div', { class: 'warning-line' }, icon('warning'), modelError)) : null,
                                !settings || modelError ? formSection({}, actionRow('Retry', () => load(), { disabled: saving })) : null
                            ]))
        ];
    };

    const redraw = renderer(root, render, () => active);
    let wasAdmin = store.isAdmin;
    const unsubscribe = store.subscribe(() => {
        if (store.isAdmin !== wasAdmin) {
            generation++;
            settings = null;
            heatingModel = null;
            modelLoaded = false;
            settingsError = undefined;
            modelError = undefined;
            loading = false;
            saving = false;
            if (store.isAdmin) {
                load();
            }
        }
        wasAdmin = store.isAdmin;
        redraw();
    });
    document.title = 'Heating Estimates';
    if (store.isAdmin) {
        load();
    } else {
        redraw();
    }
    return () => {
        active = false;
        generation++;
        unsubscribe();
    };
};

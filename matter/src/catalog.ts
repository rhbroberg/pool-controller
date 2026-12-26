// Bridged endpoints the Matter node exposes. IDs are stable so fabric state survives restarts.

import type { SpaPreheatKind } from './readyAt.js';

export type OnOffKind =
    | { type: 'task'; task: 'pool' | 'spaParty' }
    | { type: 'spaPreheat'; kind: SpaPreheatKind }
    | { type: 'device'; deviceId: string; stateReading?: string };

export type TemperatureKind = {
    type: 'temperature';
    reading: 'pool temp' | 'spa temp' | 'ambient';
};

export type PlugEndpoint = {
    id: string;
    label: string;
    matter: 'plug' | 'light';
    control: OnOffKind;
};

export type SensorEndpoint = {
    id: string;
    label: string;
    sense: TemperatureKind;
};

export type BridgeCatalog = {
    plugs: PlugEndpoint[];
    sensors: SensorEndpoint[];
};

/** endpoints Matter Home apps see under the pool bridge */
export function catalog(): BridgeCatalog {
    return {
        plugs: [
            { id: 'task-pool', label: 'Pool', matter: 'plug', control: { type: 'task', task: 'pool' } },
            {
                id: 'task-spa-preheat',
                label: 'Spa Preheat',
                matter: 'plug',
                control: { type: 'spaPreheat', kind: 'default' }
            },
            {
                id: 'task-spa-preheat-2h',
                label: 'Spa Ready in 2 Hours',
                matter: 'plug',
                control: { type: 'spaPreheat', kind: 'plus2h' }
            },
            {
                id: 'task-spa-preheat-4h',
                label: 'Spa Ready in 4 Hours',
                matter: 'plug',
                control: { type: 'spaPreheat', kind: 'plus4h' }
            },
            { id: 'task-spa-party', label: 'Spa Party', matter: 'plug', control: { type: 'task', task: 'spaParty' } },
            { id: 'device-filter', label: 'Filter', matter: 'plug', control: { type: 'device', deviceId: 'filter' } },
            { id: 'device-spa-filter', label: 'Spa Filter', matter: 'plug', control: { type: 'device', deviceId: 'aux14' } },
            {
                id: 'device-heater',
                label: 'Heater',
                matter: 'plug',
                control: { type: 'device', deviceId: 'heater1', stateReading: 'heater1 mode' }
            },
            { id: 'device-heat-pump', label: 'Heat Pump', matter: 'plug', control: { type: 'device', deviceId: 'valve4', stateReading: 'valve4 mode' } },
            { id: 'device-lights', label: 'Pool Lights', matter: 'light', control: { type: 'device', deviceId: 'lights' } },
            { id: 'device-yard-lights', label: 'Yard Lights', matter: 'light', control: { type: 'device', deviceId: 'aux3' } },
            { id: 'device-blower', label: 'Blower', matter: 'plug', control: { type: 'device', deviceId: 'aux5' } }
        ],
        sensors: [
            { id: 'temp-pool', label: 'Pool Temperature', sense: { type: 'temperature', reading: 'pool temp' } },
            { id: 'temp-spa', label: 'Spa Temperature', sense: { type: 'temperature', reading: 'spa temp' } },
            { id: 'temp-air', label: 'Air Temperature', sense: { type: 'temperature', reading: 'ambient' } }
        ]
    };
}

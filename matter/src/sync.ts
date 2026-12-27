// Derives Matter attribute values from pool state, and turns Matter OnOff commands into API calls.
// Kept free of matter.js so unit tests need only this module and the pool client.

import { catalog, type BridgeCatalog, type OnOffKind, type PlugEndpoint } from './catalog.js';
import type { PoolClient, Reading, TasksState } from './pool-client.js';
import { readyAtFor, type ReadyAtPolicy, type SpaPreheatKind } from './readyAt.js';
import { fahrenheitToMatter } from './temperature.js';
import type { ChlorinatorSync } from './chlorinator.js';

export type ReadingMap = Map<string, number | boolean | string>;

export type BridgeSnapshot = {
    onOff: Record<string, boolean>;
    temperatures: Record<string, number | null>;
};

export type SyncOptions = {
    client: PoolClient;
    chlorinator?: ChlorinatorSync;
    policy: ReadyAtPolicy;
    endpoints?: BridgeCatalog;
    now?: () => Date;
};

const isTruthy = (value: number | boolean | string | undefined) => {
    if (value === undefined) {
        return false;
    }
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return value !== 0;
    }
    return value !== '' && value !== '0' && value !== 'false';
};

export function readingsToMap(readings: Reading[]): ReadingMap {
    const map: ReadingMap = new Map();
    for (const reading of readings) {
        map.set(reading.name, reading.value);
    }
    return map;
}

export function mergeReadings(map: ReadingMap, readings: Reading[]): ReadingMap {
    const next = new Map(map);
    for (const reading of readings) {
        next.set(reading.name, reading.value);
    }
    return next;
}

/** whether a spa-preheat Matter switch should show On */
export function spaPreheatActive(tasks: TasksState | null): boolean {
    if (!tasks) {
        return false;
    }
    return Boolean(tasks.spaPreheat?.on || tasks.spaPreheat?.scheduled);
}

export function onOffForControl(
    control: OnOffKind,
    readings: ReadingMap,
    tasks: TasksState | null
): boolean {
    switch (control.type) {
    case 'task':
        return Boolean(tasks?.[control.task]?.on);
    case 'spaPreheat':
        return spaPreheatActive(tasks);
    case 'device': {
        const name = control.stateReading && (control.deviceId !== 'valve4' || readings.has(control.stateReading))
            ? control.stateReading : control.deviceId;
        return isTruthy(readings.get(name));
    }
    default: {
        const _exhaustive: never = control;
        return _exhaustive;
    }
    }
}

export function snapshotFrom(
    endpoints: BridgeCatalog,
    readings: ReadingMap,
    tasks: TasksState | null
): BridgeSnapshot {
    const onOff: Record<string, boolean> = {};
    for (const plug of endpoints.plugs) {
        onOff[plug.id] = onOffForControl(plug.control, readings, tasks);
    }
    const temperatures: Record<string, number | null> = {};
    for (const sensor of endpoints.sensors) {
        const raw = readings.get(sensor.sense.reading);
        const fahrenheit = typeof raw === 'number' ? raw : null;
        temperatures[sensor.id] = fahrenheitToMatter(fahrenheit);
    }
    return { onOff, temperatures };
}

export class PoolBridgeSync {
    readonly endpoints: BridgeCatalog;
    readonly chlorinator?: ChlorinatorSync;
    private readonly client: PoolClient;
    private readonly policy: ReadyAtPolicy;
    private readonly now: () => Date;
    private readings: ReadingMap = new Map();
    private tasks: TasksState | null = null;

    constructor(options: SyncOptions) {
        this.client = options.client;
        this.chlorinator = options.chlorinator;
        this.policy = options.policy;
        this.endpoints = options.endpoints ?? catalog();
        this.now = options.now ?? (() => new Date());
    }

    get state(): BridgeSnapshot {
        return snapshotFrom(this.endpoints, this.readings, this.tasks);
    }

    applyReadings(entries: Reading[]) {
        this.readings = mergeReadings(this.readings, entries);
    }

    applyTasks(tasks: TasksState) {
        this.tasks = tasks;
    }

    async refresh(): Promise<BridgeSnapshot> {
        const [status, tasks] = await Promise.all([
            this.client.getStatus(),
            this.client.getTasks(),
            this.chlorinator?.pending ? Promise.resolve() : this.chlorinator?.refresh()
        ]);
        this.readings = readingsToMap(status);
        this.tasks = tasks;
        return this.state;
    }

    plugById(id: string): PlugEndpoint | undefined {
        return this.endpoints.plugs.find((plug) => plug.id === id);
    }

    /** Matter controller asked to set this plug; talks to the pool API */
    async handleOnOff(endpointId: string, on: boolean): Promise<BridgeSnapshot> {
        const plug = this.plugById(endpointId);
        if (!plug) {
            throw new Error(`unknown Matter endpoint ${endpointId}`);
        }
        await this.applyControl(plug.control, on);
        // prefer the API's task body when a task write answered; otherwise refresh lightly
        return this.state;
    }

    private async applyControl(control: OnOffKind, on: boolean) {
        switch (control.type) {
        case 'task': {
            const tasks = await this.client.setTask(control.task, on);
            this.tasks = tasks;
            return;
        }
        case 'spaPreheat': {
            const readyAt = on ? readyAtFor(control.kind as SpaPreheatKind, this.policy, this.now()) : undefined;
            const tasks = await this.client.setSpaPreheat(on, readyAt);
            this.tasks = tasks;
            return;
        }
        case 'device':
            await this.client.setDevice(control.deviceId, on);
            // optimistic until the next readings push confirms
            this.readings.set(control.stateReading || control.deviceId, on ? 1 : 0);
            return;
        default: {
            const _exhaustive: never = control;
            return _exhaustive;
        }
        }
    }
}

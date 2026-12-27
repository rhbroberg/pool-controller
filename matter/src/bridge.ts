// Matter ServerNode: one Aggregator with bridged plugs, lights and temperature sensors.

import '@matter/nodejs';
import { Endpoint, Environment, ServerNode, StorageService, VendorId } from '@matter/main';
import { BridgedDeviceBasicInformationServer } from '@matter/main/behaviors/bridged-device-basic-information';
import { OnOffLightDevice } from '@matter/main/devices/on-off-light';
import { OnOffPlugInUnitDevice } from '@matter/main/devices/on-off-plug-in-unit';
import { TemperatureSensorDevice } from '@matter/main/devices/temperature-sensor';
import { DimmablePlugInUnitDevice } from '@matter/main/devices/dimmable-plug-in-unit';
import { AggregatorEndpoint } from '@matter/main/endpoints/aggregator';
import { CHLORINATOR_ENDPOINT, matterToPercent, percentToMatter } from './chlorinator.js';
import { serverLogsBehavior, type MatterServerLogs } from './server-logs.js';
import { databaseBackupsBehavior, type MatterDatabaseBackups } from './database-backups.js';

import type { BridgeConfig } from './config.js';
import type { BridgeSnapshot, PoolBridgeSync } from './sync.js';

/** Matter endpoint typing is per-device; maps hold mixed endpoints and use runtime shapes */
type BridgedOnOff = {
    state: { onOff: { onOff: boolean } };
    set: (patch: { onOff: { onOff: boolean } }) => Promise<void>;
    events: {
        onOff: {
            onOff$Changed: {
                on: (listener: (value: boolean, old: boolean, context: { offline?: boolean }) => void) => void;
            };
        };
    };
};

type BridgedTemp = {
    state: { temperatureMeasurement: { measuredValue: number | null } };
    set: (patch: { temperatureMeasurement: { measuredValue: number | null } }) => Promise<void>;
};

export type RunningBridge = {
    server: ServerNode;
    applySnapshot: (snapshot: BridgeSnapshot) => Promise<void>;
    stop: () => Promise<void>;
};

const bridgedInfo = (id: string, label: string, uniqueId: string) => ({
    nodeLabel: label,
    productName: label,
    productLabel: label,
    serialNumber: `${uniqueId}-${id}`.slice(0, 32),
    reachable: true
});

const asOnOff = (endpoint: Endpoint): BridgedOnOff => endpoint as unknown as BridgedOnOff;
const asTemp = (endpoint: Endpoint): BridgedTemp => endpoint as unknown as BridgedTemp;

/**
 * brings up the Matter bridge and wires OnOff changes (from controllers only) into sync.
 * Local/offline attribute writes used while mirroring pool state are ignored.
 */
export async function startBridge(config: BridgeConfig, sync: PoolBridgeSync, serverLogs?: MatterServerLogs, databaseBackups?: MatterDatabaseBackups): Promise<RunningBridge> {
    const environment = Environment.default;
    environment.vars.set('storage.path', config.storagePath);
    if (config.mdnsNetworkInterface) {
        environment.vars.set('mdns.networkInterface', config.mdnsNetworkInterface);
        console.log(`Matter mDNS limited to ${config.mdnsNetworkInterface}`);
    }

    const storageService = environment.get(StorageService);
    const deviceStorage = (await storageService.open('pool-bridge')).createContext('config');
    const passcode = await deviceStorage.get('passcode', config.passcode);
    const discriminator = await deviceStorage.get('discriminator', config.discriminator);
    await deviceStorage.set({
        passcode,
        discriminator,
        uniqueid: config.uniqueId
    });

    const server = await ServerNode.create({
        id: config.uniqueId,
        network: { port: config.port },
        commissioning: { passcode, discriminator },
        productDescription: {
            name: 'Pool Controller',
            deviceType: AggregatorEndpoint.deviceType
        },
        basicInformation: {
            vendorName: 'pool-controller',
            vendorId: VendorId(config.vendorId),
            nodeLabel: 'Pool Controller',
            productName: 'Pool Controller Bridge',
            productLabel: 'Pool Controller Bridge',
            productId: config.productId,
            serialNumber: `pool-${config.uniqueId}`.slice(0, 32),
            uniqueId: config.uniqueId
        }
    });

    let aggregatorType: any = AggregatorEndpoint;
    if (serverLogs && config.serverLogs) {
        aggregatorType = aggregatorType.with(serverLogsBehavior(serverLogs) as any);
    }
    if (databaseBackups && config.databaseBackups) {
        aggregatorType = aggregatorType.with(databaseBackupsBehavior(databaseBackups) as any);
    }
    const aggregator: Endpoint = aggregatorType === AggregatorEndpoint
        ? new Endpoint(AggregatorEndpoint, { id: 'aggregator' })
        : new (Endpoint as any)(aggregatorType, { id: 'aggregator' });
    await server.add(aggregator);

    const onOffEndpoints = new Map<string, BridgedOnOff>();
    const tempEndpoints = new Map<string, BridgedTemp>();

    for (const plug of sync.endpoints.plugs) {
        const options = {
            id: plug.id,
            bridgedDeviceBasicInformation: bridgedInfo(plug.id, plug.label, config.uniqueId),
            onOff: { onOff: false }
        };
        const endpoint = plug.matter === 'light'
            ? new Endpoint(OnOffLightDevice.with(BridgedDeviceBasicInformationServer), options)
            : new Endpoint(OnOffPlugInUnitDevice.with(BridgedDeviceBasicInformationServer), options);
        await aggregator.add(endpoint);
        const onOff = asOnOff(endpoint);
        onOffEndpoints.set(plug.id, onOff);

        onOff.events.onOff.onOff$Changed.on((value, _old, context) => {
            if (context.offline) {
                return;
            }
            console.log(`Matter ${plug.id} → ${value ? 'on' : 'off'}`);
            void sync.handleOnOff(plug.id, value).catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                console.error(`Matter ${plug.id} → pool failed: ${message}`);
            });
        });
    }

    for (const sensor of sync.endpoints.sensors) {
        const endpoint = new Endpoint(TemperatureSensorDevice.with(BridgedDeviceBasicInformationServer), {
            id: sensor.id,
            bridgedDeviceBasicInformation: bridgedInfo(sensor.id, sensor.label, config.uniqueId),
            temperatureMeasurement: {
                measuredValue: null,
                minMeasuredValue: null,
                maxMeasuredValue: null
            }
        });
        await aggregator.add(endpoint);
        tempEndpoints.set(sensor.id, asTemp(endpoint));
    }

    let applyChlorinator: (() => Promise<void>) | undefined;
    const chlorinator = sync.chlorinator;
    if (chlorinator?.supported) {
        const initial = percentToMatter(chlorinator.value);
        const endpoint = new Endpoint(DimmablePlugInUnitDevice.with(BridgedDeviceBasicInformationServer), {
            id: CHLORINATOR_ENDPOINT.id,
            bridgedDeviceBasicInformation: bridgedInfo(CHLORINATOR_ENDPOINT.id, CHLORINATOR_ENDPOINT.label, config.uniqueId),
            onOff: { onOff: initial.on },
            levelControl: { currentLevel: initial.level }
        });
        await aggregator.add(endpoint);

        type ChlorinatorEndpoint = {
            state: { onOff: { onOff: boolean }; levelControl: { currentLevel: number | null } };
            set: (patch: { onOff?: { onOff: boolean }; levelControl?: { currentLevel: number } }) => Promise<void>;
            events: {
                onOff: BridgedOnOff['events']['onOff'];
                levelControl: {
                    currentLevel$Changed: {
                        on: (listener: (value: number | null, old: number | null, context: { offline?: boolean }) => void) => void;
                    };
                };
            };
        };
        const device = endpoint as unknown as ChlorinatorEndpoint;

        applyChlorinator = async () => {
            if (chlorinator.pending) {
                return;
            }
            const level = device.state.levelControl.currentLevel ?? 127;
            const wanted = percentToMatter(chlorinator.value, level);
            if (device.state.onOff.onOff !== wanted.on) {
                await device.set({ onOff: { onOff: wanted.on } });
            }
            if (device.state.levelControl.currentLevel !== wanted.level) {
                await device.set({ levelControl: { currentLevel: wanted.level } });
            }
        };

        device.events.onOff.onOff$Changed.on((on, _old, context) => {
            if (context.offline) {
                return;
            }
            if (!on) {
                chlorinator.request(0);
                return;
            }
            const restored = chlorinator.restoreValue();
            if (restored !== undefined) {
                chlorinator.request(restored);
            } else {
                console.warn(`Matter ${CHLORINATOR_ENDPOINT.id}: no previous output to restore; choose a level`);
                void device.set({ onOff: { onOff: false } });
            }
        });

        device.events.levelControl.currentLevel$Changed.on((level, _old, context) => {
            if (context.offline || level === null || !device.state.onOff.onOff) {
                return;
            }
            chlorinator.request(matterToPercent(level));
        });

        chlorinator.onSettled = () => {
            void applyChlorinator?.().catch((error: unknown) => {
                console.warn(`could not push Matter chlorinator state: ${error instanceof Error ? error.message : String(error)}`);
            });
        };
    }

    const applySnapshot = async (snapshot: BridgeSnapshot) => {
        await applyChlorinator?.();
        for (const [id, on] of Object.entries(snapshot.onOff)) {
            const endpoint = onOffEndpoints.get(id);
            if (!endpoint) {
                continue;
            }
            if (endpoint.state.onOff.onOff !== on) {
                await endpoint.set({ onOff: { onOff: on } });
            }
        }
        for (const [id, measuredValue] of Object.entries(snapshot.temperatures)) {
            const endpoint = tempEndpoints.get(id);
            if (!endpoint) {
                continue;
            }
            if (endpoint.state.temperatureMeasurement.measuredValue !== measuredValue) {
                await endpoint.set({ temperatureMeasurement: { measuredValue } });
            }
        }
    };

    await server.start();
    await applySnapshot(sync.state);

    return {
        server,
        applySnapshot,
        stop: async () => {
            await server.close();
        }
    };
}

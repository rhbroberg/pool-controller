'use strict';

import { errorMessageOf } from '../types/domain';
import { isChlorinatorSetpoint } from '../protocol/setpointMenu';
import * as utils from '../utils/writer';
import * as activity from './ActivityService';
import log4js from 'log4js';

const logger = log4js.getLogger();

export interface ChlorinatorStore {
    reachesController: boolean;
    get: () => number | null;
    set: (percent: number) => number | Promise<number>;
}

let memory: number | null = null;
const memoryStore: ChlorinatorStore = {
    reachesController: false,
    get: () => memory,
    set: (percent) => {
        memory = percent;
        return percent;
    }
};

let store: ChlorinatorStore = memoryStore;
const listeners: Array<() => void> = [];
let queue: Promise<unknown> = Promise.resolve();

export function registerChlorinator(next: ChlorinatorStore) {
    store = next;
}

export function onChange(listener: () => void) {
    listeners.push(listener);
}

export function changed() {
    listeners.forEach((listener) => {
        try {
            listener();
        } catch (e) {
            logger.warn(`chlorinator onChange listener: ${errorMessageOf(e)}`);
        }
    });
}

export function resetMemory() {
    if (store === memoryStore) {
        memory = null;
    }
}

/** the cached chlorinator setpoint; reading it doesn't open the controller's menus */
export function getChlorinator() {
    return {
        setpoint: store.get(),
        minimum: 0,
        maximum: 100,
        step: 5,
        reachesController: store.reachesController === true
    };
}

export function setChlorinator(percent: unknown, user: any) {
    const who = user && user.email ? user.email : 'unknown user';
    if (!isChlorinatorSetpoint(percent)) {
        logger.warn(`REST ${who}: rejected chlorinator setpoint ${percent}`);
        return Promise.reject(utils.respondWithCode(400, {
            code: 400,
            message: 'the chlorinator setpoint must be from 0 to 100% in 5% increments'
        }));
    }
    const run = async () => {
        const previous = store.get();
        if (previous === percent) {
            return getChlorinator();
        }
        try {
            await store.set(percent);
        } catch (e) {
            logger.warn(`REST ${who}: could not set the chlorinator to ${percent}%: ${errorMessageOf(e)}`);
            changed();
            throw utils.respondWithCode(503, {
                code: 503,
                message: `couldn’t set the chlorinator on the controller: ${errorMessageOf(e)}`
            });
        }
        logger.info(`REST ${who}: chlorinator setpoint ${previous === null ? 'unknown' : `${previous}%`} -> ${percent}%`);
        activity.record(user, previous === null
            ? `Set the chlorinator to ${percent}%`
            : `Changed the chlorinator from ${previous}% to ${percent}%`);
        changed();
        return getChlorinator();
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
}

'use strict';
// What the server stores for each frame from the controller. Readings and switches are stored only
// when they change, so what a frame means depends on the frames before it; this keeps that state.
// The live controller and reprocessing of stored history share it, so both store the same things.

import { StatusEvent } from './events';

export interface StatusEntry {
    name: string;
    value: number;
}

export interface InterpretedEvent {
    eventType: string;
    status: StatusEntry[];
    message?: string;
    diffs?: { nowEnabled: string[]; nowDisabled: string[] };
}

export interface InterpreterSeed {
    readings?: Record<string, number>;
    switchesOn?: string[];
    heaterAuto?: number;
    heatPumpAuto?: number;
}

// the readings the display shows; the pool, spa and air start unknown rather than absent
const READINGS = { poolTemp: 'pool temp', spaTemp: 'spa temp', salt: 'salt', ambientTemp: 'ambient' };
const UNKNOWN = -1;
const HEATER_MODE = 'heater1 mode';
const HEAT_PUMP_MODE = 'valve4 mode';
// stored with the panel's words as the event's message; the panel cycles between the reasons for
// one fault, so each is stored once until the check system switch goes off
const CHECK_SYSTEM_REASON = 'check system reason';
const CHECK_SYSTEM_BIT = StatusEvent.bitPosition('check system')!;

interface TextDisplayLike {
    getPoolTemp(): string | undefined;
    getSpaTemp(): string | undefined;
    getSaltPPM(): string | undefined;
    getAmbientTemp(): string | undefined;
    getHeater1Mode(): string | undefined;
    getHeatPumpMode?(): string | undefined;
    getCheckSystem(): string | undefined;
}

const isTextDisplay = (event: unknown): event is TextDisplayLike =>
    !!event && typeof (event as TextDisplayLike).getPoolTemp === 'function'
    && typeof (event as TextDisplayLike).getHeater1Mode === 'function';

class FrameInterpreter {
    present!: Record<string, number>;
    previous!: Record<string, number>;
    statusMask!: number;
    enabledSwitches!: string[];
    // 1 for auto, 0 for off, undefined until the panel displays the heater line
    heaterAuto: number | undefined;
    heatPumpAuto: number | undefined;
    reasons!: string[];

    constructor() {
        this.reset();
    }

    /** forgets what has been seen, so the next frames are stored as new history */
    reset(): void {
        this.present = { 'pool temp': UNKNOWN, 'spa temp': UNKNOWN, 'ambient': UNKNOWN };
        this.previous = { 'pool temp': UNKNOWN, 'spa temp': UNKNOWN, 'ambient': UNKNOWN };
        this.statusMask = 0;
        this.enabledSwitches = [];
        this.heaterAuto = undefined;
        this.heatPumpAuto = undefined;
        this.reasons = [];
    }

    isCheckSystemOn(): boolean {
        return ((this.statusMask >> CHECK_SYSTEM_BIT) & 0x01) === 1;
    }

    /** what the panel has said is wrong since the check system switch went on, in order */
    checkSystemReasons(): string[] {
        return this.reasons.slice();
    }

    /**
     * starts from what history last recorded: readings by name, the switches that were on, and
     * the heater's mode
     **/
    seed({ readings = {}, switchesOn = [], heaterAuto, heatPumpAuto }: InterpreterSeed = {}): void {
        this.reset();
        Object.entries(readings).forEach(([name, value]) => {
            if (typeof value === 'number') {
                this.present[name] = value;
            }
        });
        switchesOn.forEach((name) => {
            const bit = StatusEvent.bitPosition(name);
            if (typeof bit !== 'undefined') {
                this.statusMask = (this.statusMask | (1 << bit)) | 0;
            }
        });
        this.heaterAuto = heaterAuto;
        this.heatPumpAuto = heatPumpAuto;
    }

    // a one-degree bounce back to the reading before is the sensor flickering, not a change.
    // leave present alone on a bounce: updating it to the bounce made 50→51→50→51 keep
    // storing every other reading, so the value twitched forever around one degree
    addIfChanged(changes: StatusEntry[], text: string | undefined, name: string): void {
        if (!text) {
            return;
        }
        const value = Number(text);
        if (this.present[name] === value) {
            return;
        }
        const flicker = typeof this.previous[name] !== 'undefined' && value === this.previous[name]
            && Math.abs(this.present[name] - value) === 1;
        if (flicker) {
            return;
        }
        changes.push({ name, value });
        this.previous[name] = this.present[name];
        this.present[name] = value;
    }

    /**
     * what to store for an event the factory made: { eventType, status }, or null when it changes
     * nothing. A status frame also says which switches went on and off; a new reason for checking
     * the system comes with its words as message
     **/
    interpret(event: unknown): InterpretedEvent | null {
        if (isTextDisplay(event)) {
            const changes: StatusEntry[] = [];
            const reason = event.getCheckSystem();
            const isNewReason = typeof reason !== 'undefined' && this.isCheckSystemOn() && !this.reasons.includes(reason);
            if (isNewReason) {
                this.reasons.push(reason!);
                changes.push({ name: CHECK_SYSTEM_REASON, value: 1 });
            }
            const heaterMode = event.getHeater1Mode();
            if (typeof heaterMode !== 'undefined') {
                const auto = /Off$/.test(heaterMode) ? 0 : 1;
                if (auto !== this.heaterAuto) {
                    this.heaterAuto = auto;
                    changes.push({ name: HEATER_MODE, value: auto });
                }
            }
            const heatPumpMode = event.getHeatPumpMode?.();
            if (typeof heatPumpMode !== 'undefined') {
                const auto = /Off$/.test(heatPumpMode) ? 0 : 1;
                if (auto !== this.heatPumpAuto) {
                    this.heatPumpAuto = auto;
                    changes.push({ name: HEAT_PUMP_MODE, value: auto });
                }
            }
            this.addIfChanged(changes, event.getPoolTemp(), READINGS.poolTemp);
            this.addIfChanged(changes, event.getSpaTemp(), READINGS.spaTemp);
            this.addIfChanged(changes, event.getSaltPPM(), READINGS.salt);
            this.addIfChanged(changes, event.getAmbientTemp(), READINGS.ambientTemp);
            if (!changes.length) {
                return null;
            }
            return isNewReason ? { eventType: 'info', status: changes, message: reason } : { eventType: 'info', status: changes };
        }
        if (event instanceof StatusEvent) {
            const diffs = event.diff(this.statusMask);
            this.statusMask = event.rawMask();
            this.enabledSwitches = event.enabledSwitches();
            if (!this.isCheckSystemOn()) {
                this.reasons = [];
            }
            if (diffs.nowEnabled.length === 0 && diffs.nowDisabled.length === 0) {
                return null;
            }
            const status = diffs.nowEnabled.map((name: string) => ({ name, value: 1 }))
                .concat(diffs.nowDisabled.map((name: string) => ({ name, value: 0 })));
            return { eventType: 'status', status, diffs };
        }
        if (event && (event as { constructor?: { name?: string } }).constructor?.name === 'ControlEvent') {
            const pressed = (event as StatusEvent).enabledSwitches();
            return pressed.length ? { eventType: 'control', status: pressed.map((name) => ({ name, value: 1 })) } : null;
        }
        return null;
    }

    /**
     * follows an event already stored as it is, as if this had decided to store it
     **/
    adopt(eventType: string, status: StatusEntry[] | undefined, message?: string): void {
        for (const entry of status || []) {
            if (typeof entry.value !== 'number') {
                continue;
            }
            if (eventType === 'info' && entry.name === CHECK_SYSTEM_REASON) {
                if (message && !this.reasons.includes(message)) {
                    this.reasons.push(message);
                }
            } else if (eventType === 'info' && entry.name === HEATER_MODE) {
                this.heaterAuto = entry.value;
            } else if (eventType === 'info' && entry.name === HEAT_PUMP_MODE) {
                this.heatPumpAuto = entry.value;
            } else if (eventType === 'info') {
                this.previous[entry.name] = this.present[entry.name];
                this.present[entry.name] = entry.value;
            } else if (eventType === 'status') {
                const bit = StatusEvent.bitPosition(entry.name);
                if (typeof bit !== 'undefined') {
                    this.statusMask = (entry.value ? (this.statusMask | (1 << bit)) : (this.statusMask & ~(1 << bit))) | 0;
                }
                if (bit === CHECK_SYSTEM_BIT && !entry.value) {
                    this.reasons = [];
                }
            }
        }
    }
}

export { FrameInterpreter, isTextDisplay, HEATER_MODE, HEAT_PUMP_MODE, CHECK_SYSTEM_REASON };

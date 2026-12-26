import { writeSync } from 'fs';
import log4js from 'log4js';
import { SerialPort } from 'serialport';

const logger = log4js.getLogger();
let port: SerialPort | undefined;

// Keep-alive the panel polls remotes with; a keypress must go on the wire within ~1ms of it.
const KEEP_ALIVE = Buffer.from([0x10, 0x02, 0x01, 0x01, 0x00, 0x14, 0x10, 0x03]);
const pendingTx: Buffer[] = [];
let roll = Buffer.alloc(0);

// USB-RS485 adapters (CH340/CH341) often drive DE/RE from RTS. Others auto-enable DE on UART
// TX — for those, leave RTS alone (POOL_SERIAL_RTS_TX=off). Default off: driving RTS on the
// Pi's CH341 was what blocked TX entirely.
const rtsMode = (): 'high' | 'low' | 'off' => {
    const raw = (process.env.POOL_SERIAL_RTS_TX || 'off').toLowerCase();
    if (raw === '1' || raw === 'high') {
        return 'high';
    }
    if (raw === '0' || raw === 'low') {
        return 'low';
    }
    return 'off';
};

const settleMs = (envName: string, fallback: number) => {
    const raw = process.env[envName];
    if (raw === undefined || raw === '') {
        return fallback;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const setRtsSync = (value: boolean) => {
    // serialport's set() is async; for the keep-alive window we need the ioctl before write.
    // Fall back to async if fd tricks fail — still better than nothing.
    try {
        const anyPort = port as SerialPort & { settings?: { rts?: boolean }; _poolRts?: boolean };
        port!.set({ rts: value }, (err) => {
            if (err) {
                logger.error(`serial RTS ${value}: ${err.message}`);
            }
        });
        anyPort._poolRts = value;
    } catch (e) {
        logger.error(`serial RTS ${value}: ${e instanceof Error ? e.message : e}`);
    }
};

const receiveMode = () => {
    const mode = rtsMode();
    if (mode === 'off') {
        return;
    }
    setRtsSync(mode !== 'high');
};

/**
 * Blast a frame onto the bus as soon as a keep-alive ends. Prefer writeSync so we don't yield
 * to the event loop inside the ~1ms reply window. One frame per poll; held-key repeats are
 * separate queued copies.
 **/
const transmitSync = (message: Buffer) => {
    if (!port?.isOpen) {
        return;
    }
    const mode = rtsMode();
    const burst = Math.max(1, Number(process.env.POOL_SERIAL_TX_BURST || 1) || 1);
    const fd = (port as SerialPort & { fd?: number }).fd;
    try {
        if (mode !== 'off') {
            setRtsSync(mode === 'high');
            const beforeMs = settleMs('POOL_SERIAL_RTS_BEFORE_MS', 0);
            if (beforeMs > 0) {
                const end = Date.now() + beforeMs;
                while (Date.now() < end) { /* spin; window is tight */ }
            }
        }
        for (let n = 0; n < burst; n++) {
            if (typeof fd === 'number' && fd >= 0) {
                writeSync(fd, message);
            } else {
                port.write(message);
            }
        }
        if (mode !== 'off') {
            const afterMs = settleMs('POOL_SERIAL_RTS_AFTER_MS', 2);
            if (afterMs > 0) {
                const end = Date.now() + afterMs;
                while (Date.now() < end) { /* spin */ }
            }
            receiveMode();
        }
        logger.debug(`serial TX complete (${burst}× sync)`);
    } catch (e) {
        logger.error(`serial TX failed: ${e instanceof Error ? e.message : e}`);
        try {
            receiveMode();
        } catch (revert) {
            logger.error(`serial RTS revert failed: ${revert instanceof Error ? revert.message : revert}`);
        }
    }
};

const flushPendingAfterKeepAlive = () => {
    if (pendingTx.length === 0 || !port?.isOpen) {
        return;
    }
    const message = pendingTx.shift()!;
    transmitSync(message);
};

/**
 * Queue a frame to send on the next panel keep-alive. The AquaLogic only listens for remote
 * keypresses in the ~1ms after 01 01; sending from the PingEvent handler is already too late.
 **/
const writeEvent = (message: Buffer): Promise<void> => {
    if (!port?.isOpen) {
        logger.error('serial write with the port closed');
        return Promise.resolve();
    }
    pendingTx.push(Buffer.from(message));
    logger.debug(`serial TX queued (${pendingTx.length} pending)`);
    return Promise.resolve();
};

/** Drop unsent key frames once the panel has confirmed — leftover repeats can toggle back.
 * Given frames, drop only those keys and keep the ones queued for other equipment. */
const cancelPending = (frames?: Buffer | Buffer[]) => {
    if (pendingTx.length === 0) {
        return;
    }
    const before = pendingTx.length;
    if (frames === undefined) {
        pendingTx.length = 0;
    } else {
        const keys = new Set((Array.isArray(frames) ? frames : [frames]).map((frame) => frame.toString('hex')));
        const kept = pendingTx.filter((frame) => !keys.has(frame.toString('hex')));
        pendingTx.splice(0, pendingTx.length, ...kept);
    }
    if (before !== pendingTx.length) {
        logger.debug(`serial TX cancelled (${before - pendingTx.length} dropped)`);
    }
};

// The panel polls its remotes many times a second, so a bus that goes quiet means the adapter
// stopped delivering, not that nothing is happening. The Pi's CH341 does this now and then: the
// kernel logs "urb stopped: -32" and never reads from it again until the port is closed and
// opened, while the open file descriptor looks fine. So the port is reopened after a silence.
const SILENCE_MS_DEFAULT = 10000;
const SILENCE_MS_MAX = 5 * 60 * 1000;
const WATCH_EVERY_MS = 2000;
const REOPEN_AFTER_MS = 2000;
const CLOSE_GIVE_UP_MS = 3000;

type PortFactory = (options: ConstructorParameters<typeof SerialPort>[0]) => SerialPort;
let makePort: PortFactory = (options) => new SerialPort(options);

let wanted: { filename: string; cb: (data: Buffer) => void } | undefined;
let lastDataAt = 0;
let receiving = false;
let reopening = false;
let silentReopens = 0;
let watchdog: ReturnType<typeof setInterval> | undefined;
let reopenTimer: ReturnType<typeof setTimeout> | undefined;

const silenceMs = () => {
    const base = settleMs('POOL_SERIAL_SILENCE_MS', SILENCE_MS_DEFAULT);
    // 0 turns the watchdog off; each reopen that brings no data doubles the wait, so a panel
    // that is switched off isn't reopened every few seconds forever
    return base === 0 ? 0 : Math.min(base * 2 ** silentReopens, Math.max(base, SILENCE_MS_MAX));
};

/** True while the port is open and the controller has been heard from since it opened. */
const isConnected = () => !!port?.isOpen && receiving;

const reopen = (reason: string) => {
    if (reopening || !wanted) {
        return;
    }
    reopening = true;
    receiving = false;
    logger.warn(`serial port ${reason}; reopening`);
    // frames queued for the old connection would go out on the new one against a changed panel
    pendingTx.length = 0;
    roll = Buffer.alloc(0);

    const old = port;
    port = undefined;
    const openAgain = () => {
        reopenTimer = setTimeout(() => {
            reopenTimer = undefined;
            reopening = false;
            openPort();
        }, REOPEN_AFTER_MS);
        reopenTimer.unref?.();
    };
    if (!old) {
        return openAgain();
    }
    old.removeAllListeners();
    old.on('error', () => {});
    if (!old.isOpen) {
        return openAgain();
    }
    // closing a wedged adapter can hang; don't wait for it for ever
    let moved = false;
    const once = () => {
        if (!moved) {
            moved = true;
            openAgain();
        }
    };
    const giveUp = setTimeout(once, CLOSE_GIVE_UP_MS);
    giveUp.unref?.();
    try {
        old.close((err) => {
            if (err) {
                logger.warn(`serial close: ${err.message}`);
            }
            clearTimeout(giveUp);
            once();
        });
    } catch (e) {
        logger.warn(`serial close: ${e instanceof Error ? e.message : e}`);
        clearTimeout(giveUp);
        once();
    }
};

const watch = () => {
    const limit = silenceMs();
    if (limit === 0 || reopening || !port?.isOpen) {
        return;
    }
    const quiet = Date.now() - lastDataAt;
    if (quiet >= limit) {
        silentReopens++;
        reopen(`has been silent for ${Math.round(quiet / 1000)}s`);
    }
};

const openPort = () => {
    if (!wanted) {
        return;
    }
    const { filename, cb } = wanted;
    const stopBits = (Number(process.env.POOL_SERIAL_STOP_BITS || 2) === 1 ? 1 : 2) as 1 | 2;
    const opened = makePort({
        path: filename,
        baudRate: 19200,
        dataBits: 8,
        parity: 'none',
        stopBits,
        autoOpen: false
    });
    port = opened;
    lastDataAt = Date.now();

    opened.open((err) => {
        if (port !== opened) {
            return;
        }
        if (err) {
            logger.error('Error: ', err.message);
            return reopen('could not be opened');
        }
        // the quiet period counts from when the port opened, not from when it was asked to
        lastDataAt = Date.now();
        try {
            receiveMode();
            logger.info(`serial open ${filename}; 19200 8N${stopBits}; RTS ${rtsMode()} for TX; send-on-keep-alive`);
        } catch (e) {
            logger.warn(`serial open but RTS init failed: ${e instanceof Error ? e.message : e}`);
        }
    });

    opened.on('error', (err: Error) => {
        if (port === opened) {
            logger.error(`serial error: ${err.message}`);
            reopen('failed');
        }
    });
    opened.on('close', () => {
        if (port === opened) {
            reopen('closed unexpectedly');
        }
    });

    opened.on('data', (data: Buffer) => {
        lastDataAt = Date.now();
        if (!receiving) {
            receiving = true;
            if (silentReopens > 0) {
                logger.info(`serial port is delivering data again after ${silentReopens} reopen${silentReopens === 1 ? '' : 's'}`);
            }
        }
        silentReopens = 0;
        logger.trace('Data:', data);
        // TX before handing bytes to the parser — every ms counts after the keep-alive.
        roll = Buffer.concat([roll.length > 56 ? roll.subarray(roll.length - 56) : roll, data]);
        let at;
        while ((at = roll.indexOf(KEEP_ALIVE)) !== -1) {
            roll = roll.subarray(at + KEEP_ALIVE.length);
            flushPendingAfterKeepAlive();
        }
        cb(data);
    });
};

const listen = (filename: string, cb: (data: Buffer) => void) => {
    wanted = { filename, cb };
    silentReopens = 0;
    receiving = false;
    reopening = false;
    clearTimeout(reopenTimer);
    clearInterval(watchdog);
    openPort();
    watchdog = setInterval(watch, WATCH_EVERY_MS);
    watchdog.unref?.();
    return port;
};

/** Stop listening and close the port; the watchdog stops too. */
const stop = () => {
    wanted = undefined;
    clearInterval(watchdog);
    clearTimeout(reopenTimer);
    watchdog = reopenTimer = undefined;
    receiving = false;
    reopening = false;
    pendingTx.length = 0;
    const old = port;
    port = undefined;
    if (old) {
        old.removeAllListeners();
        old.on('error', () => {});
        if (old.isOpen) {
            old.close(() => {});
        }
    }
};

/** Swap the SerialPort constructor, so tests can drive the driver with a fake port. */
const setPortFactory = (factory?: PortFactory) => {
    makePort = factory || ((options) => new SerialPort(options));
};

export { listen, writeEvent, cancelPending, isConnected, stop, setPortFactory };

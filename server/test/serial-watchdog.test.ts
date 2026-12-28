'use strict';
// The Pi's CH341 adapter sometimes stops delivering bytes ("urb stopped: -32") while the port stays
// open; the driver has to notice the silence and reopen the port, as a restart used to.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const serial = require('../drivers/serial');

const KEEP_ALIVE = Buffer.from([0x10, 0x02, 0x01, 0x01, 0x00, 0x14, 0x10, 0x03]);
const KEY_FRAME = Buffer.from([0x10, 0x02, 0x00, 0x83, 0x01, 0x00, 0x10, 0x03]);

class FakePort extends EventEmitter {
    isOpen = false;
    written: Buffer[] = [];
    closeCalls = 0;
    constructor(public options: any, private openError?: Error) {
        super();
    }
    open(cb: (err: Error | null) => void) {
        if (this.openError) {
            return cb(this.openError);
        }
        this.isOpen = true;
        cb(null);
    }
    close(cb?: (err: Error | null) => void) {
        this.closeCalls++;
        this.isOpen = false;
        cb?.(null);
    }
    write(bytes: Buffer) {
        this.written.push(Buffer.from(bytes));
        return true;
    }
    set(_options: unknown, cb?: (err: Error | null) => void) {
        cb?.(null);
    }
}

// A local clock avoids the experimental node:test timer API.
type FakeTimer = { at: number; delay: number; interval: boolean; callback: (...args: any[]) => void; args: any[]; unref: () => FakeTimer };
const original = {
    setTimeout: global.setTimeout,
    setInterval: global.setInterval,
    clearTimeout: global.clearTimeout,
    clearInterval: global.clearInterval,
    now: Date.now
};
const scheduled = new Set<FakeTimer>();
let currentTime = 1_000_000;

const schedule = (callback: (...args: any[]) => void, delay: number, interval: boolean, args: any[]) => {
    const timer: FakeTimer = {
        at: currentTime + (delay || 0),
        delay: delay || 0,
        interval,
        callback,
        args,
        unref: () => timer
    };
    scheduled.add(timer);
    return timer;
};

const clock = {
    enable() {
        currentTime = 1_000_000;
        const g: any = global;
        g.setTimeout = (callback: (...args: any[]) => void, delay: number, ...args: any[]) => schedule(callback, delay, false, args);
        g.setInterval = (callback: (...args: any[]) => void, delay: number, ...args: any[]) => schedule(callback, delay, true, args);
        g.clearTimeout = (timer: FakeTimer) => { scheduled.delete(timer); };
        g.clearInterval = (timer: FakeTimer) => { scheduled.delete(timer); };
        Date.now = () => currentTime;
    },
    reset() {
        global.setTimeout = original.setTimeout;
        global.setInterval = original.setInterval;
        global.clearTimeout = original.clearTimeout;
        global.clearInterval = original.clearInterval;
        Date.now = original.now;
        scheduled.clear();
    },
    tick(ms: number) {
        const end = currentTime + ms;
        while (true) {
            let next: FakeTimer | undefined;
            for (const timer of scheduled) {
                if (timer.at <= end && (!next || timer.at < next.at)) next = timer;
            }
            if (!next) break;
            currentTime = next.at;
            if (next.interval) {
                next.at += next.delay;
            } else {
                scheduled.delete(next);
            }
            next.callback(...next.args);
        }
        currentTime = end;
    }
};

describe('serial port watchdog', () => {
    let ports: FakePort[];
    let failOpens: number;
    let received: Buffer[];

    const start = () => serial.listen('/dev/fake', (data: Buffer) => received.push(data));
    const latest = () => ports[ports.length - 1];

    beforeEach(() => {
        clock.enable();
        ports = [];
        received = [];
        failOpens = 0;
        delete process.env.POOL_SERIAL_SILENCE_MS;
        serial.setPortFactory((options: any) => {
            const port = new FakePort(options, failOpens-- > 0 ? new Error('no such device') : undefined);
            ports.push(port);
            return port;
        });
    });

    afterEach(() => {
        serial.stop();
        serial.setPortFactory();
        clock.reset();
        delete process.env.POOL_SERIAL_SILENCE_MS;
    });

    it('is not connected until the controller has been heard from', () => {
        start();
        assert.equal(ports.length, 1);
        assert.equal(serial.isConnected(), false);
        latest().emit('data', KEEP_ALIVE);
        assert.equal(serial.isConnected(), true);
        assert.deepEqual(received, [KEEP_ALIVE]);
    });

    it('leaves a port alone while data keeps arriving', () => {
        start();
        for (let n = 0; n < 12; n++) {
            latest().emit('data', KEEP_ALIVE);
            clock.tick(5000);
        }
        assert.equal(ports.length, 1);
        assert.equal(latest().closeCalls, 0);
        assert.equal(serial.isConnected(), true);
    });

    it('closes and reopens a port that goes silent', () => {
        start();
        latest().emit('data', KEEP_ALIVE);
        clock.tick(9000);
        assert.equal(ports.length, 1, 'not yet');
        clock.tick(4000);
        assert.equal(ports[0].closeCalls, 1, 'the silent port is closed');
        assert.equal(serial.isConnected(), false);
        clock.tick(2500);
        assert.equal(ports.length, 2, 'a new port is opened');
        assert.equal(ports[1].isOpen, true);
        assert.equal(ports[1].options.path, '/dev/fake');
        assert.equal(ports[1].options.baudRate, 19200);
    });

    it('is connected again once the reopened port delivers', () => {
        start();
        clock.tick(15000);
        clock.tick(2500);
        assert.equal(serial.isConnected(), false, 'open, but nothing heard yet');
        latest().emit('data', KEEP_ALIVE);
        assert.equal(serial.isConnected(), true);
    });

    it('waits twice as long after a reopen that brought no data, and resets once data arrives', () => {
        start();
        clock.tick(12000); // first silence at 10s
        clock.tick(2500);
        assert.equal(ports.length, 2);
        clock.tick(12000); // 10s would have been enough before
        assert.equal(ports[1].closeCalls, 0, 'now waits 20s');
        clock.tick(10000);
        assert.equal(ports[1].closeCalls, 1);
        clock.tick(2500);
        assert.equal(ports.length, 3);
        latest().emit('data', KEEP_ALIVE);
        clock.tick(12000);
        assert.equal(ports[2].closeCalls, 1, 'back to 10s after hearing from the controller');
    });

    it('honours POOL_SERIAL_SILENCE_MS, and 0 turns the watchdog off', () => {
        process.env.POOL_SERIAL_SILENCE_MS = '4000';
        start();
        clock.tick(6000);
        assert.equal(ports[0].closeCalls, 1);
        serial.stop();

        process.env.POOL_SERIAL_SILENCE_MS = '0';
        ports.length = 0;
        start();
        clock.tick(10 * 60 * 1000);
        assert.equal(ports.length, 1);
        assert.equal(ports[0].closeCalls, 0);
    });

    it('reopens a port that closes or fails on its own', () => {
        start();
        latest().emit('data', KEEP_ALIVE);
        latest().emit('close');
        clock.tick(2500);
        assert.equal(ports.length, 2);

        latest().emit('error', new Error('device unplugged'));
        clock.tick(2500);
        assert.equal(ports.length, 3);
    });

    it('keeps trying when the port will not open', () => {
        failOpens = 3;
        start();
        assert.equal(ports.length, 1);
        for (let n = 0; n < 3; n++) {
            clock.tick(2500);
        }
        assert.equal(ports.length, 4);
        assert.equal(latest().isOpen, true);
    });

    it('does not reopen after stop', () => {
        start();
        serial.stop();
        clock.tick(60000);
        assert.equal(ports.length, 1);
    });

    it('drops frames queued for the old connection when it reopens', async () => {
        start();
        latest().emit('data', KEEP_ALIVE);
        await serial.writeEvent(KEY_FRAME);
        clock.tick(13000);
        clock.tick(2500);
        latest().emit('data', KEEP_ALIVE);
        assert.deepEqual(latest().written, [], 'the stale key press is not sent on the new connection');
    });

    it('sends a queued frame after the next keep-alive', async () => {
        start();
        await serial.writeEvent(KEY_FRAME);
        latest().emit('data', KEEP_ALIVE);
        assert.deepEqual(latest().written, [KEY_FRAME]);
    });

    it('cancels only the confirmed key and keeps other equipment’s queued keys', async () => {
        start();
        const spa = Buffer.from('1002008c0100000002000000020000a31003', 'hex');
        const heatPump = Buffer.from('1002008c0100000200000002000000a31003', 'hex');
        const menu = Buffer.from('1002008c0102000000020000000000a11003', 'hex');
        await serial.writeEvent(spa);
        await serial.writeEvent(heatPump);
        await serial.writeEvent(spa);
        await serial.writeEvent(menu);
        serial.cancelPending(Buffer.from(spa));
        serial.cancelPending([menu]);
        for (let n = 0; n < 3; n++) {
            latest().emit('data', KEEP_ALIVE);
        }
        assert.deepEqual(latest().written, [heatPump]);
    });
});

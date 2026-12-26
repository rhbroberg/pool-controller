// A serial controller driven by files, so the test decides when each display or status frame arrives.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

const dir = process.env.POOL_TEST_SERIAL_DIR;
const KEEP_ALIVE = Buffer.from([0x10, 0x02, 0x01, 0x01, 0x00, 0x14, 0x10, 0x03]);

class FakePort extends EventEmitter {
    constructor() {
        super();
        this.isOpen = false;
    }
    open(cb) {
        this.isOpen = true;
        cb(null);
        this.timer = setInterval(() => {
            for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.in')).sort()) {
                const file = path.join(dir, name);
                const data = fs.readFileSync(file);
                fs.unlinkSync(file);
                this.emit('data', name.includes('poll') ? KEEP_ALIVE : data);
                fs.appendFileSync(path.join(dir, 'ack'), name + '\n');
            }
        }, 10);
    }
    close(cb) {
        this.isOpen = false;
        clearInterval(this.timer);
        cb?.();
    }
    write(bytes) {
        fs.appendFileSync(path.join(dir, 'writes'), bytes.toString('hex') + '\n');
        return true;
    }
    set(_options, cb) {
        cb?.();
    }
}

// The preload runs before tsx can load TypeScript, so install the fake when the server loads it.
const load = Module._load;
Module._load = function (request, ...args) {
    const loaded = load.call(this, request, ...args);
    if (request === './drivers/serial' && loaded && typeof loaded.setPortFactory === 'function') {
        loaded.setPortFactory(() => new FakePort());
    }
    return loaded;
};

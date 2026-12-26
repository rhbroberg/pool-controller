'use strict';

const log4js = require('log4js');
const moment = require('moment');

var logger = log4js.getLogger();

const statusMap = [
    ['heater1', 'valve3', 'check system', 'pool', 'spa', 'filter', 'lights', 'aux1'],
    // bit 15 is named from another AquaLogic implementation; the captures never set it
    ['unknown2.1', 'unknown2.2', 'aux3', 'aux4', 'aux5', 'unknown2.6', 'valve4', 'spillover'],
    ['unknown3.1', 'unknown3.2', 'unknown3.3', 'unknown3.4', 'unknown3.5', 'unknown3.6', 'unknown3.7', 'unknown3.8'],
    ['aux14', 'superchlorinate', 'unknown4.3', 'unknown4.4', 'unknown4.5', 'unknown4.6', 'unknown4.7', 'unknown4.8']
];

class TwoWayMap {
    map: Record<string, string>;
    reverseMap: Record<string, string>;

    constructor(map: Record<string, string>) {
        this.map = map;
        this.reverseMap = {};
        for (const key in map) {
            const value = map[key];
            this.reverseMap[value] = key;
        }
    }

    fromIndex(key: string | number): string | undefined { return this.map[String(key)]; }
    fromName(key: string): string | undefined { return this.reverseMap[key]; }
}

const controlMap = new TwoWayMap({
    '0': 'aux13', // 0x00 00 00 01
    '1': 'aux14', // 0x00 00 00 02
    '2': 'superchlorinate', // 0x00 00 00 04
    '3': 'unlock config', // 0x00 00 00 08

    // curiously, bits 4-7 are not represented

    // bits 8-15 follow test/test-data/pool-decode.txt; valve3 and valve4 are confirmed by
    // presses in sample-various-bin, heater1 is not
    '8': 'valve3', // 0x00 00 01 00: 'valve3',
    // pool-decode.txt calls this valve4/heater2; named for the status bit it drives so requests
    // can be checked against it
    '9': 'valve4', // 0x00 00 02 00: 'valve4',
    '10': 'heater1', // 0x00 00 04 00: 'heater1',
    '11': 'aux8', // 0x00 00 08 00: 'aux8',

    '12': 'aux9', // 0x00 00 10 00: 'aux9',
    '13': 'aux10', // 0x00 00 20 00: 'aux10',
    '14': 'aux11', // 0x00 00 40 00: 'aux11',
    '15': 'aux12', // 0x00 00 80 00: 'aux12',

    '16': 'lights', // 0x00 01 00 00: 'lights',
    '17': 'aux1', // 0x00 02 00 00: 'aux1',
    '18': 'aux2', // 0x00 04 00 00: 'aux2',
    '19': 'aux3', //0x00 08 00 00: 'aux3',

    '20': 'aux4', // 0x00 10 00 00: 'aux4',
    '21': 'aux5', // 0x00 20 00 00: 'aux5',
    '22': 'aux6', // 0x00 40 00 00: 'aux6',
    '23': 'aux7', // 0x00 80 00 00: 'aux7',

    '24': 'right', // 0x01 00 00 00: 'right',
    '25': 'menu', // 0x02 00 00 00: 'menu',
    '26': 'left', // 0x04 00 00 00: 'left',
    '27': 'off', // 0x08 00 00 00: 'off',

    '28': 'minus', // 0x10 00 00 00: 'minus',
    '29': 'plus', // 0x20 00 00 00: 'plus',
    '30': 'spillover', // 0x40 00 00 00: 'spillover',
    '31': 'filter' // 0x80 00 00 00: 'filter',
});

// what this installation's panel calls its generic outputs, as it displays them ("Blower /
// Turned On"); each was confirmed in mystic-pool-rs485-various by one keypress turning the
// output's status bit on and a second turning it off
const panelLabels = {
    aux3: 'Yard Lights', // key 00 08 00 00, status byte 1 bit 0x04; the 2019 capture shows "Yard Light"
    aux5: 'Blower', // key 00 20 00 00, status byte 1 bit 0x10
    aux14: 'Spa Filter', // key 00 00 00 02, status byte 3 bit 0x01; also brings valve3 and aux1 on
    valve4: 'Heat Pump' // key 00 00 02 00, status byte 1 bit 0x40; the capture's panel shows "Valve4"
};

class Event {
    now: number;
    validMsb: number | undefined;
    validLsb: number | undefined;
    frame: Buffer;

    constructor(frame: Buffer | undefined | null, header: number[]) {
        this.now = moment().valueOf();
        this.validMsb = header[0];
        this.validLsb = header[1];

        if (frame) {
            this.frame = frame;
            this.verifyEventType(this.validMsb, this.validLsb);
        } else {
            this.frame = Buffer.alloc(32, 0);
            this.frame.writeUInt8(0x10, 0);
            this.frame.writeUInt8(0x02, 1);
            this.frame.writeUInt8(this.validMsb, 2);
            this.frame.writeUInt8(this.validLsb, 3);
        }
    }

    verifyEventType(msb: number | undefined, lsb: number | undefined): void {
        const isValid = ((typeof msb === 'undefined' || this.frame.readUInt8(2) === msb) &&
            (typeof lsb === 'undefined' || this.frame.readUInt8(3) == lsb)) ? true : false;
        if (!isValid) {
            const woe = `wrong message type created: (${this.frame.readUInt8(2)}, ${this.frame.readUInt8(3)} != (${msb}, ${lsb}) `;
            logger.error(woe);
            throw new Error(woe);
        }
    }

    toHexString(): string {
        return (this.frame as Buffer & { toHexString(): string }).toHexString();
    }
}

class ChecksummedEvent extends Event {
    constructor(frame: Buffer | undefined | null, header: number[]) {
        super(frame, header);

        // only verify instances with valid starting data
        if (frame) {
            if (!this.verifyChecksum()) {
                throw new Error('checksum failure');
            }
        }
    }

    verifyChecksum(): boolean {
        const msb = this.frame.readUInt8(this.frame.length - 4);
        const lsb = this.frame.readUInt8(this.frame.length - 3);
        const messageChecksum = msb * 256 + lsb;

        logger.trace(`msb ${msb} and lsb ${lsb}`);

        const computedChecksum = this.computeChecksum();
        if (messageChecksum !== computedChecksum) {
            logger.error(`checksum mismatch: found ${messageChecksum.toString(16)}, computed ${computedChecksum.toString(16)}; ${msb} ${lsb}`);
            logger.error('message: ', this.frame.toString());
            return false;
        }
        return true;
    }

    computeChecksum(length?: number): number {
        var checksum = 0;
        const size = length ? length : this.frame.length - 2;

        for (var i = 0; i < size - 2; i++) {
            checksum += this.frame.readUInt8(i);
        }

        return checksum;
    }

    freeze(newLength: number): void {
        var resizedBuf = this.frame.slice(0, newLength + 2);
        this.frame = resizedBuf;
        const checksum = this.computeChecksum(); // don't checksum trailing stanza
        const msb = Math.floor(checksum / 256);
        const lsb = checksum % 256;

        logger.debug('computed checksum is ', checksum.toString(16), msb.toString(16), lsb.toString(16));

        resizedBuf.writeUInt8(msb, this.frame.length - 4);
        resizedBuf.writeUInt8(lsb, this.frame.length - 3);
        resizedBuf.writeUInt8(0x10, this.frame.length - 2);
        resizedBuf.writeUInt8(0x03, this.frame.length - 1);
        this.frame = resizedBuf;
    }

    // StatusEvent and ControlEvent implement this
    bitsToName?(cb: (name: string, isOn: boolean) => void): void;

    prettyBits(wantsOn: boolean | number): string {
        let msg = '';

        this.bitsToName!((name, isOn) => {
            if (Boolean(wantsOn) === isOn) {
                msg += `'${name}' `;
            }
        });
        return msg;
    }

    enabledSwitches(): string[] {
        const enabled: string[] = [];

        this.bitsToName!((name, isOn) => {
            if (isOn) {
                enabled.push(name);
            }
        });
        return enabled;
    }

    disabledSwitches(): string[] {
        const disabled: string[] = [];

        this.bitsToName!((name, isOn) => {
            if (!isOn) {
                disabled.push(name);
            }
        });
        return disabled;
    }

    bitToInt(byte: number, mask: number): number {
        return byte & mask ? 1 : 0;
    }
}

// 10 02 01 01 ckmsb cklsb
class PingEvent extends Event {
    constructor(frame?: Buffer) {
        super(frame, PingEvent.header());
    }

    static header(): number[] {
        return [0x01, 0x01];
    }
}

class UnidentifiedPingEvent extends ChecksummedEvent {
    secondByte: number;

    constructor(frame?: Buffer) {
        super(frame, UnidentifiedPingEvent.header());

        this.secondByte = this.frame.readUInt8(3);
    }

    static header(): number[] {
        return [0x04];
    }
}

class UnidentifiedStatusEvent extends ChecksummedEvent {
    constructor(frame?: Buffer) {
        super(frame, UnidentifiedStatusEvent.header());
    }

    static header(): number[] {
        return [0x00, 0x04];
    }
}

// 10 02 01 02 ... ckmsg cklsb
class StatusEvent extends ChecksummedEvent {
    constructor(frame?: Buffer) {
        super(frame, StatusEvent.header());
    }

    static header(): number[] {
        return [0x01, 0x02];
    }

    // bit position of a named switch within rawMask(), or undefined
    static bitPosition(name: any) {
        for (let byte = 0; byte < statusMap.length; byte++) {
            const bit = statusMap[byte].indexOf(name);
            if (bit !== -1) {
                return byte * 8 + bit;
            }
        }
        return undefined;
    }

    textBitMaskFromByte(byte: any) {
        let mask = `${this.bitToInt(byte, 0x01)}${this.bitToInt(byte, 0x02)}${this.bitToInt(byte, 0x04)}${this.bitToInt(byte, 0x08)}`;
        mask += `.${this.bitToInt(byte, 0x10)}${this.bitToInt(byte, 0x20)}${this.bitToInt(byte, 0x40)}${this.bitToInt(byte, 0x80)}`;

        return mask;
    }

    asString() {
        let msg = this.textBitMaskFromByte(this.frame.readUInt8(4));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(5));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(6));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(7));

        return msg;
    }

    bitsToName(callback: any) {
        for (let byte = 0; byte < 4; byte++) {
            for (let bit = 0; bit < 8; bit++) {
                callback(statusMap[byte][bit], this.bitToInt(this.frame.readUInt8(byte + 4), Math.pow(2, bit)));
            }
        }
    }

    rawMask() {
        const mask = (this.frame.readUInt8(4)) +
            (this.frame.readUInt8(5) << 8) +
            (this.frame.readUInt8(6) << 16) +
            (this.frame.readUInt8(7) << 24);

        return mask;
    }

    diff(previousMask: any) {
        let nowEnabled = [] as any[];
        let nowDisabled = [] as any[];

        const currentMask = this.rawMask();
        const changedMask = previousMask ^ currentMask;

        for (let bitShift = 0; bitShift < 32; bitShift++) {
            const isChanged = changedMask >> bitShift;
            if (isChanged & 0x01) {
                if ((currentMask >> bitShift) & 0x01) {
                    nowEnabled.push(statusMap[Math.floor(bitShift / 8)][bitShift % 8]);
                } else {
                    nowDisabled.push(statusMap[Math.floor(bitShift / 8)][bitShift % 8]);
                }
            }
        }

        return { 'nowEnabled': nowEnabled, 'nowDisabled': nowDisabled };
    }
}

// the readings the panel and the wireless remote show as text
class TextDisplayEvent extends ChecksummedEvent {
    text: string;

    constructor(frame: Buffer | undefined | null, header: number[]) {
        super(frame, header);
        this.text = frame ? frame.toString('ascii', 4) : '';
    }

    clearText() {
        // only what's between the header, the trailing NULL, and the checksum is interesting
        return this.frame.toString('ascii', 4, this.frame.length - 5);
    }

    // the panel LCD is two lines of 20 characters; a set high bit marks a blinking character
    // and '_' is the panel's degree sign
    panelLines() {
        const lineLength = 20;
        const lines = [] as any[];
        const blinking = [] as any[];
        const end = this.frame.length - 5;

        for (let start = 4; start < end; start += lineLength) {
            let text = '';
            const blinks = [] as any[];
            for (let i = start; i < Math.min(start + lineLength, end); i++) {
                const c = this.frame.readUInt8(i);
                if (c & 0x80) {
                    blinks.push(i - start);
                }
                const ch = String.fromCharCode(c & 0x7f);
                text += ch === '_' ? '°' : ch;
            }
            lines.push(text);
            blinking.push(blinks);
        }
        return { lines, blinking };
    }

    extractValue(clause: any) {
        const match = this.text.match(clause);
        return match ? match[1] : undefined;
    }

    getSaltPPM() {
        return this.extractValue(/ +Salt Level +(\d+) PPM/);
    }

    getAmbientTemp() {
        return this.extractValue(/ +Air Temp +(\d+)_F/);
    }

    getPoolTemp() {
        return this.extractValue(/ +Pool Temp +(\d+)_F/);
    }

    getSpaTemp() {
        return this.extractValue(/ +Spa Temp +(\d+)_F/);
    }

    getHeater1() {
        return this.extractValue(/ +Heater1 +Manual +([^ ]+)/);
    }

    // the heater key switches between "Manual Off" and "Auto Control"; the heater1 status
    // bit only reports whether it is firing
    getHeater1Mode() {
        const plain = Buffer.from(this.frame.subarray(4, this.frame.length - 5).map((c) => c & 0x7f)).toString('latin1');
        const match = plain.match(/Heater1 +(Manual Off|Manual On|Auto Control)/);
        return match ? match[1] : undefined;
    }

    // The heat pump's status bit goes off with the circulation pumps; its display keeps the
    // selected mode. Pool Heat Pump and Spa Heat Pump are separate setpoint screens.
    getHeatPumpMode() {
        const plain = Buffer.from(this.frame.subarray(4, this.frame.length - 5).map((c) => c & 0x7f)).toString('latin1');
        const match = plain.match(/(Heat ?Pump|Heater2) +(Manual Off|Manual On|Auto Control)/i);
        if (!match || match.index === undefined) {
            return undefined;
        }
        const before = plain.slice(0, match.index);
        if (/(?:Pool|Spa|Aux\d*) *$/.test(before) || /[A-Za-z0-9]$/.test(before)) {
            return undefined;
        }
        const mode = match[2].toLowerCase();
        return mode === 'manual off' ? 'Manual Off' : mode === 'manual on' ? 'Manual On' : 'Auto Control';
    }

    // what the "Check System" screen says is wrong, such as "Low Salt" or "No Flow-Filter Pump";
    // the reason may be blinking, so the high bits are cleared first
    getCheckSystem() {
        const plain = Buffer.from(this.frame.subarray(4, this.frame.length - 5).map((c) => c & 0x7f)).toString('latin1');
        const match = plain.match(/Check System +(\S.*?) *$/);
        return match ? match[1] : undefined;
    }
}

// 10 02 01 03 .... ckmsb cklsb
class DisplayUpdateEvent extends TextDisplayEvent {
    constructor(frame?: Buffer) {
        super(frame, DisplayUpdateEvent.header());
    }

    static header(): number[] {
        return [0x01, 0x03];
    }
}

// 10 02 04 0a .... ckmsb cklsb: what the wireless remote shows. A few bytes the remote uses for
// its own lights come before the text, which carries the same readings as the panel's
class WirelessDisplayEvent extends TextDisplayEvent {
    constructor(frame?: Buffer) {
        super(frame, WirelessDisplayEvent.header());
    }

    static header(): number[] {
        return [0x04, 0x0a];
    }
}

// 10 02 00 83 01 [xx yy zz aa] [xx yy zz aa] 00 ckmsb cklsb
// dox said  0x83, 0x01 but i find 0x00 0x8c
// 0x8c wireless, 0x03 keypad, 0x02 panel. POOL_CONTROL_DEST overrides the LSB (hex).
class ControlEvent extends ChecksummedEvent {
    constructor(frame?: Buffer) {
        super(frame, ControlEvent.header());
    }

    static header(): number[] {
        const raw = process.env.POOL_CONTROL_DEST;
        const dest = raw ? Number.parseInt(raw, 16) : 0x8c;
        return [0x00, Number.isFinite(dest) ? dest : 0x8c];
    }

    static isControl(name: any) {
        return typeof controlMap.fromName(name) !== 'undefined';
    }

    textBitMaskFromByte(byte: any) {
        let mask = `${this.bitToInt(byte, 0x80)}${this.bitToInt(byte, 0x40)}${this.bitToInt(byte, 0x20)}${this.bitToInt(byte, 0x10)}`;
        mask += `.${this.bitToInt(byte, 0x08)}${this.bitToInt(byte, 0x04)}${this.bitToInt(byte, 0x02)}${this.bitToInt(byte, 0x01)}`;

        return mask;
    }

    rawMask() {
        let mask = (this.frame.readUInt8(5) << 24) +
            (this.frame.readUInt8(6) << 16) +
            (this.frame.readUInt8(7) << 8) +
            (this.frame.readUInt8(8));

        return mask;
    }

    bitsToName(callback: any) {
        let commandBits = this.rawMask();

        logger.trace('individual command bytes are ',
            this.frame.readUInt8(5),
            this.frame.readUInt8(6),
            this.frame.readUInt8(7),
            this.frame.readUInt8(8));

        for (let bitShift = 0; bitShift < 32; bitShift++) {
            let singleBit = commandBits >> bitShift;
            callback(controlMap.fromIndex(bitShift), singleBit & 0x01);
        }
    }

    asString() {
        let msg = this.textBitMaskFromByte(this.frame.readUInt8(5));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(6));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(7));
        msg += ' ' + this.textBitMaskFromByte(this.frame.readUInt8(8));

        return msg;
    }

    // extend this class for InitiateControlEvent?

    toggleControls(toToggle: any) {
        let bytes = [0, 0, 0, 0];

        toToggle.forEach((s: any) => {
            const bitPosition = Number(controlMap.fromName(s));
            const whichByte = Math.floor(bitPosition / 8);
            bytes[whichByte] |= (0x01 << (bitPosition % 8));
        });

        // write bytes to buffer
        for (let byte = 0; byte < 4; byte++)
        {
            this.frame.writeUInt8(bytes[byte], 8 - byte); // locations: 8, 7, 6, 5 (highest location is lowest byte in block)
            this.frame.writeUInt8(bytes[byte], 12 - byte); // locations 12, 11, 10, 9 (ditto)
        }
        logger.debug('created control message:', this.asString(), this.prettyBits(1));
    }

    toggleControlsAlternate(toToggle: any) {
        // first build the mask from each bit location
        var mask = 0;
        toToggle.forEach((s: string) => {
            const bitPosition = Number(controlMap.fromName(s));
            mask |= (0x01 << bitPosition);
        });

        // set bit position indexed into each byte to be written out
        for (let byte = 0; byte < 4; byte++) {
            let thisByte = 0;
            for (let bit = 0; bit < 8; bit++) {
                thisByte |= ((mask >> (byte * 8)) & 0xff);
            }
            this.frame.writeUInt8(thisByte, 8 - byte); // locations: 8, 7, 6, 5 (highest location is lowest byte in block)
            this.frame.writeUInt8(thisByte, 12 - byte); // locations: 12, 11, 10, 9 (ditto)
        }

        logger.debug('created conrol message:', this.asString(), this.prettyBits(1));
    }

    myToHexString(buf: any) {
        var readable;

        for (var i = 0; i < buf.length; i++) {
            if (!readable) {
                readable = '';
            } else {
                readable += ' ';
            }
            readable += buf[i].toString(16).padStart(2, 0);
        }
        return readable;
    }

    payload() {
        // local/2byte: wired keypad frame (00 02 / 00 03) with a 2-byte key duplicated —
        // required by older firmware for menu/lights; wireless keeps the 4-byte 00 8c form.
        const style = (process.env.POOL_CONTROL_STYLE || 'wireless').toLowerCase();
        if (style === 'local' || style === '2byte' || style === 'wired') {
            const k0 = this.frame.readUInt8(5);
            const k1 = this.frame.readUInt8(6);
            this.frame.writeUInt8(k0, 4);
            this.frame.writeUInt8(k1, 5);
            this.frame.writeUInt8(k0, 6);
            this.frame.writeUInt8(k1, 7);
            this.freeze(10);
        } else {
            this.frame.writeUInt8(0x01, 4);
            this.frame.writeUInt8(0x00, 13);
            this.freeze(16);
        }

        logger.debug('payload is ', this.myToHexString(this.frame));
        return this.frame;
    }

}

// e0 18 80 e6 18 9e e0 1e 80
class MotorTelemetryEvent extends Event {
    constructor(frame?: Buffer) {
        super(frame, MotorTelemetryEvent.header());
    }

    static header(): number[] {
        return [0xe0, 0x18];
    }
}

/*
    a block of non-toggle commands from an internet discussion?  will have to investigate
// 10 02 00 8c 01 00 01 00 00 00 01 00 00 00 00 a1 10 03
    /*
    Here is the strings that work for my controller, they were a little different then what you are using.

Filter
10 2 0 5 2 0 2 0 7F 0 9A 10 3 On
10 2 0 5 0 2 0 2 7F 0 9A 10 3 Off

Lights
10 2 0 5 20 0 20 0 7F 0 D6 10 3 On
10 2 0 5 0 20 0 20 7F 0 D6 10 3 Off

Cleaner
10 2 0 5 10 0 0 10 0 0 7F 0 B6 10 3 On
10 2 0 5 0 10 0 0 10 0 7F 0 B6 10 3 off

Waterfall
10 2 0 5 8 0 8 0 7F 0 A6 10 3 On
10 2 0 5 0 8 0 8 7F 0 A6 10 3 Off

// example of lights-on
// payload = new Buffer([0x10, 0x2, 0x00, 0x05, 0x20, 0x00, 0x20, 0x00, 0x7F, 0x00, 0xD6, 0x10, 0x03]);

*/

export { PingEvent, DisplayUpdateEvent, WirelessDisplayEvent, StatusEvent, MotorTelemetryEvent, ControlEvent, UnidentifiedPingEvent, UnidentifiedStatusEvent, panelLabels, statusMap };

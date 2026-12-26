'use strict';
require('../config/config');

var { Event } = require('../models/event');
const { StatusEvent } = require('../protocol/events');
const { CHECK_SYSTEM_REASON } = require('../protocol/interpreter');
const log4js = require('log4js');
var logger = log4js.getLogger();

// must match the names server.js records for display updates
const infoNames = ['ambient', 'pool temp', 'spa temp', 'salt', 'heater1 mode', 'valve4 mode'];

var latestInfo = async (name: string) => {
    const doc = await Event.findOne({ eventType: 'info', status: { $elemMatch: { name: name } } })
        .sort({ timestamp: -1 })
        .hint('eventType_statusName_timestamp')
        .lean();
    if (!doc) {
        return undefined;
    }
    const reading = doc.status.find((entry: any) => entry.name === name);
    return {
        name: name,
        category: 'info',
        value: reading.value,
        timestamp: doc.timestamp
    };
};

var latestSwitches = async () => {
    const doc = await Event.findOne({ eventType: 'status' })
        .sort({ timestamp: -1 })
        .hint('eventType_timestamp')
        .lean();
    if (!doc || !doc.raw) {
        return [];
    }

    // each status frame carries every switch bit, not only the ones that changed
    const raw = Buffer.from(doc.raw.buffer ? doc.raw.buffer : doc.raw);
    return switchesOf(new StatusEvent(raw), doc.timestamp);
};

/**
 * why the panel asks for the system to be checked: value counts the reasons, which message lists
 **/
export function reasonReading(reasons: string[], timestamp: any) {
    const reading: { name: string; category: string; value: number; timestamp: any; message?: string } = { name: CHECK_SYSTEM_REASON, category: 'info', value: reasons.length, timestamp: timestamp };
    if (reasons.length) {
        reading.message = reasons.join(', ');
    }
    return reading;
}

// the reasons stored since the check system switch last went on
var latestReasons = async (switches: any[]) => {
    const checkSystem = switches.find((reading) => reading.name === 'check system');
    if (!checkSystem) {
        return undefined;
    }
    if (!checkSystem.value) {
        return reasonReading([], checkSystem.timestamp);
    }
    const wentOn = await Event.findOne({ eventType: 'status', status: { $elemMatch: { name: 'check system', value: 1 } } })
        .sort({ timestamp: -1 })
        .hint('eventType_statusName_timestamp')
        .select({ timestamp: 1 })
        .lean();
    const docs = await Event.find({ eventType: 'info', 'status.name': CHECK_SYSTEM_REASON, timestamp: { $gte: wentOn ? wentOn.timestamp : new Date(0) } })
        .sort({ timestamp: 1 })
        .hint('eventType_statusName_timestamp')
        .select({ timestamp: 1, message: 1 })
        .lean();
    const reasons = [...new Set(docs.map((doc: any) => doc.message).filter((message: any) => message))];
    return reasonReading(reasons as string[], docs.length ? docs[docs.length - 1].timestamp : checkSystem.timestamp);
};

/**
 * every named switch in a status frame, as GET /status reports them
 **/
export function switchesOf(statusEvent: any, timestamp: any) {
    const switches: any[] = [];
    statusEvent.bitsToName((name: string, isOn: boolean) => {
        if (!name.startsWith('unknown')) {
            switches.push({
                name: name,
                category: 'status',
                value: isOn,
                timestamp: timestamp
            });
        }
    });
    return switches.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * returns the most recent recorded value of every status and info reading
 *
 * returns List
 **/
export async function getCurrentStatus() {
    const [info, switches] = await Promise.all([
        Promise.all(infoNames.map(latestInfo)),
        latestSwitches()
    ]);
    const reason = await latestReasons(switches);

    const readings = info.concat(reason).filter((reading) => reading).concat(switches);
    logger.debug('current status has', readings.length, 'readings');
    return readings;
}

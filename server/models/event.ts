'use strict';

import mongoose from 'mongoose';

const Schema = mongoose.Schema;

const EventSchema = new Schema({
    _id: mongoose.Schema.Types.ObjectId,
    raw: Buffer,
    timestamp: {
        type: Date,
        default: Date.now
    },
    eventType: String,
    source: String,
    command: [{
        name: String,
        onOff: Boolean
    }],
    status: [{
        name: String,
        value: Number
    }],
    // set on 'action' events: the signed-in account that acted, and what it did
    user: String,
    message: String
});

// the server syncs these at startup, dropping any index that isn't listed here
// one named reading over a time range, and its newest or oldest value. status.name is an array,
// so this index is the only one that can seek a single reading; the eventType indexes cannot
EventSchema.index({ eventType: 1, 'status.name': 1, timestamp: -1 }, { name: 'eventType_statusName_timestamp' });
// the event log's pages of chosen kinds, every event of one kind in a window, and the oldest
// info or status event. ordered by time within a kind, not by reading name
EventSchema.index({ eventType: 1, timestamp: -1 }, { name: 'eventType_timestamp' });
// the oldest events, for retention and the start of history
EventSchema.index({ timestamp: 1 }, { name: 'timestamp' });
// one account's actions, newest first. sparse so the controller's own events, which have no
// account, stay out of it
EventSchema.index({ user: 1, timestamp: -1 }, { name: 'user_timestamp', sparse: true });

const Event = mongoose.model('events', EventSchema);

export { Event };

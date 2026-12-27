// Optional administrator-only maintenance cluster. Logs are returned only in command responses;
// no log content is stored in readable or subscribable Matter attributes.

import { ClusterBehavior } from '@matter/main';
import {
    AccessLevel, AttributeElement, ClusterElement, ClusterModel, CommandElement, FieldElement, Matter
} from '@matter/main/model';
import {
    Command, MutableCluster, ClusterRegistry, TlvObject, TlvField, TlvOptionalField,
    TlvString, TlvBoolean, TlvUInt8, TlvUInt16
} from '@matter/main/types';
import type { PoolClient } from './pool-client.js';

export const SERVER_LOGS_CLUSTER_ID = 0xfff1fc20;
const MAX_RESPONSE_BYTES = 900;
const admin = { invokeAcl: AccessLevel.Administer };
const text = (maxLength: number) => TlvString.bound({ maxLength });

const readRequest = TlvObject({
    limit: TlvOptionalField(0, TlvUInt8),
    before: TlvOptionalField(1, text(32)),
    after: TlvOptionalField(2, text(32)),
    search: TlvOptionalField(3, text(200)),
    levels: TlvOptionalField(4, text(64))
});
const jsonResponse = TlvObject({ json: TlvField(0, TlvString) });
const emptyRequest = TlvObject({});
const rotationRequest = TlvObject({
    maxSizeMB: TlvOptionalField(0, TlvUInt16),
    maxFiles: TlvOptionalField(1, TlvUInt8),
    confirm: TlvField(2, TlvBoolean)
});

export const ServerLogsCluster = MutableCluster({
    id: SERVER_LOGS_CLUSTER_ID,
    name: 'PoolMaintenanceLogs',
    revision: 1,
    commands: {
        readLogs: Command(0, readRequest, 1, jsonResponse, admin),
        getLogRotation: Command(2, emptyRequest, 3, jsonResponse, admin),
        setLogRotation: Command(4, rotationRequest, 5, jsonResponse, admin)
    }
});
ClusterRegistry.register(ServerLogsCluster);

const responseSchema = (name: string) => CommandElement(
    { name, id: name === 'ReadLogsResponse' ? 1 : name === 'GetLogRotationResponse' ? 3 : 5, conformance: 'M', direction: 'response' },
    FieldElement({ name: 'Json', id: 0, type: 'string', conformance: 'M' })
);

const schema = ClusterElement(
    { name: 'PoolMaintenanceLogs', id: SERVER_LOGS_CLUSTER_ID },
    AttributeElement({ name: 'ClusterRevision', id: 0xfffd, type: 'ClusterRevision', default: 1 }),
    CommandElement(
        { name: 'ReadLogs', id: 0, access: 'A', conformance: 'M', direction: 'request', response: 'ReadLogsResponse' },
        FieldElement({ name: 'Limit', id: 0, type: 'uint8', conformance: 'O' }),
        FieldElement({ name: 'Before', id: 1, type: 'string', conformance: 'O' }),
        FieldElement({ name: 'After', id: 2, type: 'string', conformance: 'O' }),
        FieldElement({ name: 'Search', id: 3, type: 'string', conformance: 'O' }),
        FieldElement({ name: 'Levels', id: 4, type: 'string', conformance: 'O' })
    ),
    responseSchema('ReadLogsResponse'),
    CommandElement(
        { name: 'GetLogRotation', id: 2, access: 'A', conformance: 'M', direction: 'request', response: 'GetLogRotationResponse' }
    ),
    responseSchema('GetLogRotationResponse'),
    CommandElement(
        { name: 'SetLogRotation', id: 4, access: 'A', conformance: 'M', direction: 'request', response: 'SetLogRotationResponse' },
        FieldElement({ name: 'MaxSizeMB', id: 0, type: 'uint16', conformance: 'O' }),
        FieldElement({ name: 'MaxFiles', id: 1, type: 'uint8', conformance: 'O' }),
        FieldElement({ name: 'Confirm', id: 2, type: 'bool', conformance: 'M' })
    ),
    responseSchema('SetLogRotationResponse')
);
const clusterModel = new ClusterModel(schema);
(Matter.children as any).push(clusterModel);

export type MatterLogQuery = {
    limit?: number;
    before?: string;
    after?: string;
    search?: string;
    levels?: string;
};

type LogEntry = { id: string; timestamp: string; level: string; message: string; truncated?: boolean };

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** keeps a Matter response small while preserving a cursor to the entries left out */
export function fitLogPage(page: any, forward: boolean): any {
    const result = { ...page, entries: [...(page.entries as LogEntry[])] };
    if (sizeOf(result) <= MAX_RESPONSE_BYTES) {
        return result;
    }
    while (result.entries.length > 1 && sizeOf(result) > MAX_RESPONSE_BYTES) {
        if (forward) {
            // forward batches are newest first; keep the oldest so following skips nothing
            result.entries.shift();
            result.follow = result.entries[0].id;
            result.hasMore = true;
        } else {
            result.entries.pop();
            result.next = result.entries[result.entries.length - 1].id;
        }
    }
    if (result.entries.length === 1 && sizeOf(result) > MAX_RESPONSE_BYTES) {
        const entry = { ...result.entries[0], truncated: true };
        let chars = Array.from(entry.message);
        result.entries = [entry];
        while (chars.length > 0 && sizeOf(result) > MAX_RESPONSE_BYTES) {
            chars = chars.slice(0, Math.floor(chars.length * 0.75));
            entry.message = `${chars.join('')}…`;
        }
    }
    return result;
}

export class MatterServerLogs {
    constructor(private readonly client: Pick<PoolClient, 'request'>) {}

    private async call(method: string, route: string, body?: unknown): Promise<any> {
        const account = await this.client.request('GET', '/users/me');
        const accountBody = account.body as any;
        if (account.status !== 200 || !accountBody || accountBody.role !== 'admin') {
            throw new Error('only an administrator can view or manage server logs');
        }
        const response = await this.client.request(method, route, body === undefined ? {} : { body });
        if (response.status !== 200) {
            const message = (response.body as any)?.message;
            throw new Error(`${method} ${route.split('?')[0]} failed (${response.status})${message ? `: ${message}` : ''}`);
        }
        return response.body;
    }

    async read(query: MatterLogQuery = {}) {
        const limit = query.limit ?? 5;
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
            throw new Error('limit must be from 1 to 20');
        }
        if (query.before && query.after) {
            throw new Error('use either before or after');
        }
        const params = new URLSearchParams({ limit: String(limit) });
        for (const key of ['before', 'after', 'search', 'levels'] as const) {
            const value = query[key];
            if (value) {
                params.set(key, value);
            }
        }
        const page = await this.call('GET', `/maintenance/logs?${params}`);
        return fitLogPage(page, Boolean(query.after));
    }

    getRotation() {
        return this.call('GET', '/maintenance/logs/rotation');
    }

    async setRotation(request: { maxSizeMB?: number; maxFiles?: number; confirm: boolean }) {
        if (request.confirm !== true) {
            throw new Error('confirm must be true to change log rotation');
        }
        const body: Record<string, number> = {};
        if (request.maxSizeMB !== undefined) {
            body.maxSizeMB = request.maxSizeMB;
        }
        if (request.maxFiles !== undefined) {
            body.maxFiles = request.maxFiles;
        }
        if (Object.keys(body).length === 0) {
            throw new Error('give maxSizeMB or maxFiles to change');
        }
        return this.call('PUT', '/maintenance/logs/rotation', body);
    }
}

export function serverLogsBehavior(logs: MatterServerLogs) {
    const Base: any = ClusterBehavior.for(ServerLogsCluster, clusterModel);
    return class extends Base {
        private authorize() {
            const context = this.context as any;
            const location = {
                path: [],
                endpoint: this.endpoint.number,
                cluster: SERVER_LOGS_CLUSTER_ID
            };
            if (typeof context?.authorityAt !== 'function' ||
                context.authorityAt(AccessLevel.Administer, location) !== 1) {
                throw new Error('only a Matter administrator can view or manage server logs');
            }
        }

        async readLogs(request: MatterLogQuery) {
            this.authorize();
            return { json: JSON.stringify(await logs.read(request)) };
        }

        async getLogRotation() {
            this.authorize();
            return { json: JSON.stringify(await logs.getRotation()) };
        }

        async setLogRotation(request: { maxSizeMB?: number; maxFiles?: number; confirm: boolean }) {
            this.authorize();
            return { json: JSON.stringify(await logs.setRotation(request)) };
        }
    };
}

// Optional administrator-only database maintenance cluster. Backup details are returned only
// in command responses.

import { ClusterBehavior } from '@matter/main';
import {
    AccessLevel, AttributeElement, ClusterElement, ClusterModel, CommandElement, FieldElement, Matter
} from '@matter/main/model';
import {
    Command, MutableCluster, ClusterRegistry, TlvObject, TlvField, TlvOptionalField,
    TlvString, TlvBoolean, TlvUInt16
} from '@matter/main/types';
import type { PoolClient } from './pool-client.js';

export const DATABASE_BACKUPS_CLUSTER_ID = 0xfff1fc21;
const MAX_RESPONSE_BYTES = 900;
const admin = { invokeAcl: AccessLevel.Administer };
const text = (maxLength: number) => TlvString.bound({ maxLength });
const BACKUP_ID = /^pool-backup-\d{8}T\d{9}Z-(manual|scheduled)-[a-f0-9]{8}\.ndjson\.gz$/;

type Field = { name: string; type: 'uint16' | 'string' | 'bool'; tlv: any; optional?: boolean };
const field = {
    offset: { name: 'Offset', type: 'uint16', tlv: TlvUInt16, optional: true },
    confirm: (optional = false): Field => ({ name: 'Confirm', type: 'bool' as const, tlv: TlvBoolean, optional }),
    id: { name: 'Id', type: 'string', tlv: text(100) },
    scheduled: { name: 'Scheduled', type: 'bool', tlv: TlvBoolean, optional: true },
    time: { name: 'Time', type: 'string', tlv: text(5), optional: true },
    keep: { name: 'Keep', type: 'uint16', tlv: TlvUInt16, optional: true }
} satisfies Record<string, any>;

const definitions: Array<{ key: string; name: string; fields: Field[] }> = [
    { key: 'listBackups', name: 'ListBackups', fields: [field.offset as Field] },
    { key: 'createBackup', name: 'CreateBackup', fields: [field.confirm()] },
    { key: 'restoreBackup', name: 'RestoreBackup', fields: [field.id as Field, field.confirm()] },
    { key: 'setBackupSettings', name: 'SetBackupSettings', fields: [field.scheduled as Field, field.time as Field, field.keep as Field, field.confirm()] }
];

const commands: Record<string, any> = {};
const elements: any[] = [
    AttributeElement({ name: 'ClusterRevision', id: 0xfffd, type: 'ClusterRevision', default: 1 })
];
definitions.forEach((definition, index) => {
    const id = index * 2;
    const request: Record<string, any> = {};
    definition.fields.forEach((f, i) => {
        const key = f.name[0].toLowerCase() + f.name.slice(1);
        request[key] = f.optional ? TlvOptionalField(i, f.tlv) : TlvField(i, f.tlv);
    });
    commands[definition.key] = Command(id, TlvObject(request), id + 1, TlvObject({ json: TlvField(0, TlvString) }), admin);
    elements.push(
        CommandElement(
            { name: definition.name, id, access: 'A', conformance: 'M', direction: 'request', response: `${definition.name}Response` },
            ...definition.fields.map((f, i) => FieldElement({ name: f.name, id: i, type: f.type, conformance: f.optional ? 'O' : 'M' }))
        ),
        CommandElement(
            { name: `${definition.name}Response`, id: id + 1, conformance: 'M', direction: 'response' },
            FieldElement({ name: 'Json', id: 0, type: 'string', conformance: 'M' })
        )
    );
});

export const DatabaseBackupsCluster = MutableCluster({
    id: DATABASE_BACKUPS_CLUSTER_ID,
    name: 'PoolMaintenanceBackups',
    revision: 1,
    commands
} as any);
ClusterRegistry.register(DatabaseBackupsCluster);

const clusterModel = new ClusterModel(ClusterElement(
    { name: 'PoolMaintenanceBackups', id: DATABASE_BACKUPS_CLUSTER_ID },
    ...elements
));
(Matter.children as any).push(clusterModel);

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

export class MatterDatabaseBackups {
    constructor(private readonly client: Pick<PoolClient, 'request'> & Partial<Pick<PoolClient, 'forgetRestoredSession'>>) {}

    private async call(method: string, route: string, body?: unknown): Promise<any> {
        const account = await this.client.request('GET', '/users/me');
        const accountBody = account.body as any;
        if (account.status !== 200 || !accountBody || accountBody.role !== 'admin') {
            throw new Error('only an administrator can manage database backups');
        }
        const response = await this.client.request(method, route, body === undefined ? {} : { body });
        if (response.status !== 200) {
            const message = (response.body as any)?.message;
            throw new Error(`${method} ${route} failed (${response.status})${message ? `: ${message}` : ''}`);
        }
        return response.body;
    }

    private summary(status: any, offset = 0) {
        const all: any[] = status.backups || [];
        const result: any = {
            settings: {
                scheduled: status.settings.scheduled,
                time: status.settings.time,
                keep: status.settings.keep,
                timeZone: status.settings.timeZone
            },
            nextRunAt: status.nextRunAt,
            running: status.running ?? null,
            lastError: status.lastError ? String(status.lastError).slice(0, 100) : null,
            total: all.length,
            backups: [] as any[],
            next: null as number | null
        };
        for (let i = offset; i < all.length; i++) {
            const backup = all[i];
            result.backups.push({ id: backup.id, sizeBytes: backup.sizeBytes });
            result.next = i + 1 < all.length ? i + 1 : null;
            if (sizeOf(result) > MAX_RESPONSE_BYTES) {
                result.backups.pop();
                result.next = i;
                break;
            }
        }
        return result;
    }

    async list(request: { offset?: number } = {}) {
        const offset = request?.offset ?? 0;
        if (!Number.isInteger(offset) || offset < 0) {
            throw new Error('offset must be a whole number of at least 0');
        }
        return this.summary(await this.call('GET', '/maintenance/backups'), offset);
    }

    private confirm(value: boolean) {
        if (value !== true) {
            throw new Error('confirm must be true for database maintenance');
        }
    }

    async create(request: { confirm: boolean }) {
        this.confirm(request.confirm);
        const result = await this.call('POST', '/maintenance/backups');
        return { backup: result.backup, removed: (result.removed || []).length };
    }

    async restore(request: { id: string; confirm: boolean }) {
        this.confirm(request.confirm);
        if (typeof request.id !== 'string' || !BACKUP_ID.test(request.id)) {
            throw new Error('choose a backup from the server\'s list');
        }
        const result = await this.call('POST', '/maintenance/backups/restore', { id: request.id });
        if (result.signInRequired) {
            this.client.forgetRestoredSession?.();
        }
        return { restored: result.restored, signInRequired: Boolean(result.signInRequired) };
    }

    async setSettings(request: { scheduled?: boolean; time?: string; keep?: number; confirm: boolean }) {
        this.confirm(request.confirm);
        const body: Record<string, unknown> = {};
        if (request.scheduled !== undefined) {
            if (typeof request.scheduled !== 'boolean') throw new Error('scheduled must be true or false');
            body.scheduled = request.scheduled;
        }
        if (request.time !== undefined) {
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(request.time)) throw new Error('time must be HH:mm');
            body.time = request.time;
        }
        if (request.keep !== undefined) {
            if (!Number.isInteger(request.keep) || request.keep < 1 || request.keep > 365) {
                throw new Error('keep must be a whole number from 1 to 365');
            }
            body.keep = request.keep;
        }
        if (Object.keys(body).length === 0) {
            throw new Error('give scheduled, time or keep to change');
        }
        return this.summary(await this.call('PUT', '/maintenance/backups/settings', body));
    }
}

export function databaseBackupsBehavior(backups: MatterDatabaseBackups) {
    const Base: any = ClusterBehavior.for(DatabaseBackupsCluster, clusterModel);
    return class extends Base {
        private authorize() {
            const context = this.context as any;
            const location = {
                path: [],
                endpoint: this.endpoint.number,
                cluster: DATABASE_BACKUPS_CLUSTER_ID
            };
            if (typeof context?.authorityAt !== 'function' ||
                context.authorityAt(AccessLevel.Administer, location) !== 1) {
                throw new Error('only a Matter administrator can manage database backups');
            }
        }

        async listBackups(request: { offset?: number }) {
            this.authorize();
            return { json: JSON.stringify(await backups.list(request)) };
        }

        async createBackup(request: { confirm: boolean }) {
            this.authorize();
            return { json: JSON.stringify(await backups.create(request)) };
        }

        async restoreBackup(request: { id: string; confirm: boolean }) {
            this.authorize();
            return { json: JSON.stringify(await backups.restore(request)) };
        }

        async setBackupSettings(request: { scheduled?: boolean; time?: string; keep?: number; confirm: boolean }) {
            this.authorize();
            return { json: JSON.stringify(await backups.setSettings(request)) };
        }
    };
}

import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import {
    EVENT_TYPES,
    HEATED_BODIES,
    HEATING_DEVICES,
    LIGHT_IDS,
    PANEL_KEYS,
    SETPOINT_MAX,
    SETPOINT_MIN,
    WATER_MODES
} from './catalog.js';
import type { PoolClient } from './pool-client.js';
import { errorResult, runTool } from './result.js';

const confirmSchema = z.literal(true).describe('must be true; confirms a physical pool action');

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true } as const;
const writeHint = { readOnlyHint: false, destructiveHint: true, idempotentHint: true } as const;

export type ToolRuntime = {
    client: PoolClient;
    allowControl: boolean;
};

export function registerTools(server: McpServer, runtime: ToolRuntime): void {
    const { client } = runtime;

    server.registerTool('get_account', {
        title: 'Get account',
        description: 'The pool account this MCP server is signed in as, including its role.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/users/me')));

    server.registerTool('get_status', {
        title: 'Get status',
        description: 'Latest value of every pool status and info reading: temperatures, switches, salt, water flow.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/status')));

    server.registerTool('list_devices', {
        title: 'List devices',
        description: 'Configured controller devices.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/devices')));

    server.registerTool('get_device', {
        title: 'Get device',
        description: 'On/off state of one controller switch. Aliases: spafilter, yardlights, blower, heatpump.',
        inputSchema: z.object({
            deviceId: z.string().min(1).describe('switch name such as filter, lights, heater1, heatpump')
        }),
        annotations: readOnly
    }, async ({ deviceId }) => runTool(() => client.get(`/devices/${encodeURIComponent(deviceId)}`)));

    server.registerTool('get_tasks', {
        title: 'Get tasks',
        description: 'Pool, spa preheat and spa party task state, including a scheduled preheat and whether it is dark.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/tasks')));

    server.registerTool('get_heating', {
        title: 'Get heating',
        description: 'Setpoints, heater and heat pump state, and the heating estimate when a pump and heat source are running.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/heating')));

    server.registerTool('get_setpoint', {
        title: 'Get setpoint',
        description: 'The setpoint one heating device uses for the pool or spa.',
        inputSchema: z.object({
            body: z.enum(HEATED_BODIES),
            device: z.enum(HEATING_DEVICES)
        }),
        annotations: readOnly
    }, async ({ body, device }) => runTool(() => client.get(`/heating/setpoints/${body}/${device}`)));

    server.registerTool('get_chlorinator', {
        title: 'Get chlorinator setpoint',
        description: 'The pool chlorinator’s normal output setpoint (0–100% in 5% increments), or null until the server has read it from the controller.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/chlorinator')));

    server.registerTool('get_heating_model', {
        title: 'Get heating model',
        description: 'The heating model the estimates use, or null until one has been saved.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/heating/model')));

    server.registerTool('get_weather', {
        title: 'Get weather',
        description: "Today's forecast at the pool zip code, as last fetched.",
        annotations: readOnly
    }, async () => runTool(() => client.get('/weather')));

    server.registerTool('get_history', {
        title: 'Get history',
        description: 'Recorded readings for named series in a time window.',
        inputSchema: z.object({
            names: z.array(z.string().min(1)).min(1).describe('readings such as pool temp, spa temp, salt, heater1'),
            from: z.string().optional().describe('ISO 8601 start; defaults to 24 hours before to'),
            to: z.string().optional().describe('ISO 8601 end, exclusive; defaults to now'),
            maxPoints: z.number().int().min(10).max(5000).optional(),
            resolution: z.number().int().min(60).optional().describe('shortest bucket in seconds')
        }),
        annotations: readOnly
    }, async ({ names, from, to, maxPoints, resolution }) => runTool(() => client.get('/history', {
        names, from, to, maxPoints, resolution
    })));

    server.registerTool('get_history_availability', {
        title: 'Get history availability',
        description: 'Local days that have pool temp, spa temp or salt readings.',
        inputSchema: z.object({
            names: z.array(z.string().min(1)).optional(),
            from: z.string().optional(),
            to: z.string().optional()
        }),
        annotations: readOnly
    }, async ({ names, from, to }) => runTool(() => client.get('/history/availability', { names, from, to })));

    server.registerTool('get_events', {
        title: 'Get events',
        description: 'A page of the event log, newest first unless order is asc.',
        inputSchema: z.object({
            types: z.array(z.enum(EVENT_TYPES)).optional(),
            user: z.string().optional(),
            cursor: z.string().optional(),
            order: z.enum(['desc', 'asc']).optional(),
            limit: z.number().int().min(1).max(200).optional()
        }),
        annotations: readOnly
    }, async ({ types, user, cursor, order, limit }) => runTool(() => client.get('/events', {
        types, user, cursor, order, limit
    })));

    server.registerTool('get_event_users', {
        title: 'Get event users',
        description: 'Account names that have recorded actions, for filtering the event log.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/events/users')));

    const maintenanceAdmin = async () => {
        const account = await client.get('/users/me');
        if (!account || typeof account !== 'object' || Array.isArray(account) || account.role !== 'admin') {
            throw new Error('only an administrator can view or manage server logs');
        }
    };
    const logLevels = z.array(z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']));

    server.registerTool('get_server_logs', {
        title: 'Get server logs',
        description: 'Maintenance: a batch of server logs, newest first. Requires an administrator account. Pass next as before to read older entries.',
        inputSchema: z.object({
            limit: z.number().int().min(1).max(200).optional().describe('number of entries; default 50'),
            before: z.string().optional().describe('next cursor from the previous batch, for older entries'),
            search: z.string().max(500).optional().describe('literal text to find, ignoring case'),
            levels: logLevels.optional().describe('log levels to include; all levels when omitted')
        }),
        annotations: readOnly
    }, async ({ limit, before, search, levels }) => runTool(async () => {
        await maintenanceAdmin();
        return client.get('/maintenance/logs', {
            limit: limit ?? 50, before, search, levels: levels?.length ? levels : undefined
        });
    }));

    server.registerTool('follow_server_logs', {
        title: 'Follow server logs',
        description: 'Maintenance: new server log entries after a cursor, like tail -f. Requires an administrator account. Start with the follow cursor from get_server_logs, then pass each response’s follow cursor to the next call. If hasMore is true, call again immediately. If reset is true, start over with get_server_logs.',
        inputSchema: z.object({
            after: z.string().min(1).describe('follow cursor from a previous log response'),
            limit: z.number().int().min(1).max(200).optional().describe('number of entries; default 50'),
            search: z.string().max(500).optional().describe('literal text to find, ignoring case'),
            levels: logLevels.optional().describe('log levels to include; all levels when omitted'),
            waitSeconds: z.number().int().min(0).max(30).optional().describe('seconds to wait for new matching entries; default 0')
        }),
        annotations: readOnly
    }, async ({ after, limit, search, levels, waitSeconds }) => runTool(async () => {
        const deadline = Date.now() + (waitSeconds ?? 0) * 1000;
        let cursor = after;
        for (;;) {
            await maintenanceAdmin();
            const page = await client.get('/maintenance/logs', {
                limit: limit ?? 50, after: cursor, search, levels: levels?.length ? levels : undefined
            });
            if (!page || typeof page !== 'object' || Array.isArray(page)) {
                return page;
            }
            const entries = Array.isArray(page.entries) ? page.entries : [];
            if (entries.length > 0 || page.reset || page.hasMore || Date.now() >= deadline) {
                return page;
            }
            if (typeof page.follow === 'string') {
                cursor = page.follow;
            }
            await new Promise((resolve) => setTimeout(resolve, Math.min(1000, Math.max(0, deadline - Date.now()))));
        }
    }));

    server.registerTool('get_server_log_rotation', {
        title: 'Get server log rotation',
        description: 'Maintenance: the size at which server logs rotate and how many log files are kept. Requires an administrator account.',
        annotations: readOnly
    }, async () => runTool(async () => {
        await maintenanceAdmin();
        return client.get('/maintenance/logs/rotation');
    }));

    const backupAdmin = async () => {
        const account = await client.get('/users/me');
        if (!account || typeof account !== 'object' || Array.isArray(account) || account.role !== 'admin') {
            throw new Error('only an administrator can manage database backups');
        }
    };
    const backupId = z.string().regex(/^pool-backup-\d{8}T\d{9}Z-(manual|scheduled)-[a-f0-9]{8}\.ndjson\.gz$/)
        .describe('backup identifier from get_database_backups');
    const backupTransferLimit = 4 * 1024 * 1024;

    server.registerTool('get_database_backups', {
        title: 'Get database backups',
        description: 'Maintenance: lists database backups on the server, the daily backup schedule and retention. Requires an administrator account.',
        annotations: readOnly
    }, async () => runTool(async () => {
        await backupAdmin();
        return client.get('/maintenance/backups');
    }));

    server.registerTool('download_database_backup', {
        title: 'Download database backup',
        description: 'Maintenance: downloads a database backup as base64, up to 4 MB. Larger backups are available through the REST download endpoint. The backup contains account information. Requires an administrator account.',
        inputSchema: z.object({ id: backupId }),
        annotations: readOnly
    }, async ({ id }) => runTool(async () => {
        await backupAdmin();
        const status: any = await client.get('/maintenance/backups');
        const found = status?.backups?.find((backup: any) => backup.id === id);
        if (!found) {
            throw new Error('there is no such database backup');
        }
        if (found.sizeBytes > backupTransferLimit) {
            throw new Error('this backup is larger than 4 MB; download it through the REST API or a maintenance screen');
        }
        const data = await client.transferBackup('GET', `/maintenance/backups/${encodeURIComponent(id)}/download`);
        return { id, sizeBytes: data.length, contentBase64: data.toString('base64') };
    }));

    server.registerTool('get_panel_display', {
        title: 'Get panel display',
        description: 'The most recent text shown on the AquaLogic panel.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/panel/display', undefined, [200, 404])));

    server.registerTool('get_system_info', {
        title: 'Get system info',
        description: 'Pool controller service identity, API version and git commit.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/system/info')));

    server.registerTool('get_temperature_summary', {
        title: 'Get temperature summary',
        description: 'Pool and spa temperature summary from the environment API.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/temperature')));

    server.registerTool('get_pool_temperature', {
        title: 'Get pool temperature',
        description: 'Temperature status for the pool or spa body.',
        inputSchema: z.object({
            body: z.enum(HEATED_BODIES)
        }),
        annotations: readOnly
    }, async ({ body }) => runTool(() => client.get(`/temperature/${body}`)));

    server.registerTool('get_heater_state', {
        title: 'Get heater state',
        description: 'Heater state for the pool or spa body.',
        inputSchema: z.object({
            body: z.enum(HEATED_BODIES)
        }),
        annotations: readOnly
    }, async ({ body }) => runTool(() => client.get(`/temperature/heater/${body}`)));

    server.registerTool('list_filtration', {
        title: 'List filtration',
        description: 'Filtration pumps known to the environment API.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/filtration')));

    server.registerTool('get_filtration', {
        title: 'Get filtration',
        description: 'On/off state of one filtration pump.',
        inputSchema: z.object({
            pumpId: z.string().min(1)
        }),
        annotations: readOnly
    }, async ({ pumpId }) => runTool(() => client.get(`/filtration/${encodeURIComponent(pumpId)}`)));

    server.registerTool('list_lights', {
        title: 'List lights',
        description: 'Lighting zones known to the lighting API.',
        annotations: readOnly
    }, async () => runTool(() => client.get('/lighting')));

    server.registerTool('get_light', {
        title: 'Get light',
        description: 'On/off state of the underwater or yard lights.',
        inputSchema: z.object({
            lightId: z.enum(LIGHT_IDS)
        }),
        annotations: readOnly
    }, async ({ lightId }) => runTool(() => client.get(`/lighting/${lightId}`)));

    if (!runtime.allowControl) {
        return;
    }

    server.registerTool('set_device', {
        title: 'Set device',
        description: 'Turn a controller switch on or off. Requires confirm: true.',
        inputSchema: z.object({
            deviceId: z.string().min(1),
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ deviceId, on, confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to change equipment');
        }
        return runTool(() => client.put(`/devices/${encodeURIComponent(deviceId)}/${on}`));
    });

    server.registerTool('set_pool_task', {
        title: 'Set pool task',
        description: 'Turn the pool task on (spillover + filter) or off (filter off). Requires confirm: true.',
        inputSchema: z.object({
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ on }) => runTool(() => client.put('/tasks/pool', { on }, [200, 409])));

    server.registerTool('set_spa_preheat', {
        title: 'Set spa preheat',
        description: 'Start or stop spa preheat. Optional readyAt schedules heating. Requires confirm: true.',
        inputSchema: z.object({
            on: z.boolean(),
            readyAt: z.string().optional().describe('ISO 8601 time the spa should be ready'),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ on, readyAt }) => {
        const body: { on: boolean; readyAt?: string } = { on };
        if (on && readyAt) {
            body.readyAt = readyAt;
        }
        return runTool(() => client.put('/tasks/spaPreheat', body, [200, 409]));
    });

    server.registerTool('set_spa_party', {
        title: 'Set spa party',
        description: 'Start or stop spa party (preheat plus blower, and lights when dark). Requires confirm: true.',
        inputSchema: z.object({
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ on }) => runTool(() => client.put('/tasks/spaParty', { on }, [200, 409])));

    server.registerTool('set_water_mode', {
        title: 'Set water mode',
        description: 'Set water flow to pool, spa or spillover. Requires confirm: true.',
        inputSchema: z.object({
            mode: z.enum(WATER_MODES),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ mode }) => runTool(() => client.put(`/water/mode/${mode}`)));

    server.registerTool('set_setpoint', {
        title: 'Set setpoint',
        description: `Set a pool or spa heater/heat-pump setpoint (${SETPOINT_MIN}–${SETPOINT_MAX}°F). Requires confirm: true.`,
        inputSchema: z.object({
            body: z.enum(HEATED_BODIES),
            device: z.enum(HEATING_DEVICES),
            degrees: z.number().int().min(SETPOINT_MIN).max(SETPOINT_MAX),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ body, device, degrees }) =>
        runTool(() => client.put(`/heating/setpoints/${body}/${device}/${degrees}`)));

    server.registerTool('set_chlorinator', {
        title: 'Set chlorinator setpoint',
        description: 'Set the pool chlorinator’s normal output (0–100% in 5% increments) through the controller’s Settings menu. Send the final value once, since each change takes the controller through its menus. Requires an administrator account and confirm: true.',
        inputSchema: z.object({
            percent: z.number().int().min(0).max(100).multipleOf(5).describe('chlorinator output in percent, 0–100 in steps of 5'),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ percent, confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to change the chlorinator');
        }
        return runTool(() => client.put(`/chlorinator/setpoint/${percent}`));
    });

    server.registerTool('set_server_log_rotation', {
        title: 'Set server log rotation',
        description: 'Maintenance: change when server logs rotate and how many log files are kept. Reducing retention deletes older logs. Requires an administrator account and confirm: true.',
        inputSchema: z.object({
            maxSizeMB: z.number().int().min(1).max(100).optional().describe('rotate the current log at this size in megabytes'),
            maxFiles: z.number().int().min(1).max(20).optional().describe('number of log files to keep, including the current one'),
            confirm: z.literal(true).describe('must be true; confirms changing log rotation')
        }),
        annotations: writeHint
    }, async ({ maxSizeMB, maxFiles, confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to change log rotation');
        }
        return runTool(async () => {
            await maintenanceAdmin();
            const body: Record<string, number> = {};
            if (maxSizeMB !== undefined) {
                body.maxSizeMB = maxSizeMB;
            }
            if (maxFiles !== undefined) {
                body.maxFiles = maxFiles;
            }
            if (Object.keys(body).length === 0) {
                throw new Error('give maxSizeMB or maxFiles to change');
            }
            return client.put('/maintenance/logs/rotation', body);
        });
    });

    server.registerTool('create_database_backup', {
        title: 'Back up database now',
        description: 'Maintenance: creates a database backup now and deletes the oldest backups beyond the retention count. Requires an administrator account and confirm: true.',
        inputSchema: z.object({
            confirm: z.literal(true).describe('must be true; confirms creating a backup and applying retention')
        }),
        annotations: { ...writeHint, idempotentHint: false }
    }, async ({ confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to create a database backup');
        }
        return runTool(async () => {
            await backupAdmin();
            return client.json('POST', '/maintenance/backups');
        });
    });

    server.registerTool('set_database_backup_settings', {
        title: 'Set database backup schedule and retention',
        description: 'Maintenance: change the daily backup schedule, in the server’s local time zone, and the number of backups to keep. Reducing retention deletes older backups. Requires an administrator account and confirm: true.',
        inputSchema: z.object({
            scheduled: z.boolean().optional().describe('whether to back up every day'),
            time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().describe('daily local time, HH:mm; default 04:00'),
            keep: z.number().int().min(1).max(365).optional().describe('number of backups to keep; default 14'),
            confirm: z.literal(true).describe('must be true; confirms changing backup settings')
        }),
        annotations: writeHint
    }, async ({ scheduled, time, keep, confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to change database backup settings');
        }
        return runTool(async () => {
            await backupAdmin();
            const body: Record<string, string | number | boolean> = {};
            if (scheduled !== undefined) body.scheduled = scheduled;
            if (time !== undefined) body.time = time;
            if (keep !== undefined) body.keep = keep;
            if (Object.keys(body).length === 0) {
                throw new Error('give scheduled, time or keep to change');
            }
            return client.put('/maintenance/backups/settings', body);
        });
    });

    server.registerTool('restore_database_backup', {
        title: 'Restore database backup',
        description: 'Maintenance: replaces the entire database, including history, settings and accounts. Give either id for a backup on the server or contentBase64 for a backup file from another device (up to 4 MB). Requires an administrator account and confirm: true.',
        inputSchema: z.object({
            id: backupId.optional(),
            contentBase64: z.string().min(1).max(Math.ceil(backupTransferLimit / 3) * 4).optional()
                .describe('contents of a backup file, encoded as base64'),
            confirm: z.literal(true).describe('must be true; confirms replacing the database')
        }),
        annotations: { ...writeHint, idempotentHint: false }
    }, async ({ id, contentBase64, confirm }) => {
        if (confirm !== true) {
            return errorResult('confirm must be true to restore the database');
        }
        return runTool(async () => {
            await backupAdmin();
            if ((id === undefined) === (contentBase64 === undefined)) {
                throw new Error('give either id or contentBase64');
            }
            let result: any;
            if (id !== undefined) {
                result = await client.json('POST', '/maintenance/backups/restore', { body: { id } });
            } else {
                const content = contentBase64!;
                const data = Buffer.from(content, 'base64');
                if (data.length === 0 || data.toString('base64') !== content) {
                    throw new Error('contentBase64 must be valid base64');
                }
                if (data.length > backupTransferLimit) {
                    throw new Error('this backup is larger than 4 MB; upload it through the REST API or a maintenance screen');
                }
                const response = await client.transferBackup('POST', '/maintenance/backups/upload', data);
                result = JSON.parse(response.toString('utf8'));
            }
            if (result?.signInRequired) {
                client.forgetRestoredSession();
            }
            return result;
        });
    });

    server.registerTool('press_panel_key', {
        title: 'Press panel key',
        description: 'Press one AquaLogic panel key. Requires confirm: true.',
        inputSchema: z.object({
            key: z.enum(PANEL_KEYS),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ key }) => runTool(() => client.put(`/panel/keys/${key}`)));

    server.registerTool('set_filtration', {
        title: 'Set filtration',
        description: 'Turn a filtration pump on or off. Requires confirm: true.',
        inputSchema: z.object({
            pumpId: z.string().min(1),
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ pumpId, on }) =>
        runTool(() => client.put(`/filtration/${encodeURIComponent(pumpId)}/${on}`)));

    server.registerTool('set_heater', {
        title: 'Set heater',
        description: 'Turn the pool or spa heater on or off. Requires confirm: true.',
        inputSchema: z.object({
            body: z.enum(HEATED_BODIES),
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ body, on }) =>
        runTool(() => client.put(`/temperature/heater/${body}/${on ? 'on' : 'off'}`)));

    server.registerTool('set_light', {
        title: 'Set light',
        description: 'Turn underwater or yard lights on or off. Requires confirm: true.',
        inputSchema: z.object({
            lightId: z.enum(LIGHT_IDS),
            on: z.boolean(),
            confirm: confirmSchema
        }),
        annotations: writeHint
    }, async ({ lightId, on }) => runTool(() => client.put(`/lighting/${lightId}/${on}`)));
}

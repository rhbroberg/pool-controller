// Stable names for the MCP surface. Admin, account-management and factory-reset
// routes stay on the REST API; this catalog is the owner-facing pool.

export const READ_TOOLS = [
    'get_account',
    'get_status',
    'list_devices',
    'get_device',
    'get_tasks',
    'get_heating',
    'get_setpoint',
    'get_chlorinator',
    'get_heating_model',
    'get_weather',
    'get_history',
    'get_history_availability',
    'get_events',
    'get_event_users',
    'get_server_logs',
    'follow_server_logs',
    'get_server_log_rotation',
    'get_database_backups',
    'download_database_backup',
    'get_panel_display',
    'get_system_info',
    'get_temperature_summary',
    'get_pool_temperature',
    'get_heater_state',
    'list_filtration',
    'get_filtration',
    'list_lights',
    'get_light'
] as const;

export const WRITE_TOOLS = [
    'set_device',
    'set_pool_task',
    'set_spa_preheat',
    'set_spa_party',
    'set_water_mode',
    'set_setpoint',
    'set_chlorinator',
    'set_server_log_rotation',
    'create_database_backup',
    'set_database_backup_settings',
    'restore_database_backup',
    'press_panel_key',
    'set_filtration',
    'set_heater',
    'set_light'
] as const;

export const RESOURCE_URIS = [
    'pool://account',
    'pool://status',
    'pool://tasks',
    'pool://heating',
    'pool://chlorinator',
    'pool://weather',
    'pool://panel',
    'pool://system',
    'pool://maintenance/logs',
    'pool://maintenance/logs/rotation',
    'pool://maintenance/backups'
] as const;

export const PROMPT_NAMES = [
    'pool-overview',
    'spa-ready',
    'heating-status'
] as const;

export const WATER_MODES = ['pool', 'spa', 'spillover'] as const;
export const PANEL_KEYS = ['menu', 'left', 'right', 'minus', 'plus'] as const;
export const HEATED_BODIES = ['pool', 'spa'] as const;
export const HEATING_DEVICES = ['heater1', 'heatpump'] as const;
export const LIGHT_IDS = ['underwater', 'yard'] as const;
export const EVENT_TYPES = ['status', 'info', 'control', 'action', 'failed', 'unrecognized'] as const;

export const SETPOINT_MIN = 65;
export const SETPOINT_MAX = 104;

export type ReadTool = (typeof READ_TOOLS)[number];
export type WriteTool = (typeof WRITE_TOOLS)[number];

export function toolNames(allowControl: boolean): string[] {
    return allowControl ? [...READ_TOOLS, ...WRITE_TOOLS] : [...READ_TOOLS];
}

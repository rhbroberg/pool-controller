// What the page knows about this pool: names, equipment, roles and the rules for showing them.

import type {
    AuthProvider,
    HeatingDeviceStatus,
    HeatingModel,
    HeatingStatus,
    Reading,
    ScheduledPreheat,
    SystemInfo,
    TasksState,
    WeatherForecast
} from './types.js';

export const DEFAULT_POOL_NAME = 'Pool';

const DISPLAY_NAMES: Record<string, string> = {
    'pool temp': 'Pool',
    'spa temp': 'Spa',
    ambient: 'Air',
    heater1: 'Heater',
    superchlorinate: 'Super Chlorinate',
    aux14: 'Spa Filter',
    aux3: 'Yard Lights',
    aux5: 'Blower',
    valve4: 'Heat Pump',
    spillover: 'Spillover'
};

export const displayName = (name: string) => DISPLAY_NAMES[name] || name.replace(/\b\w/g, (letter) => letter.toUpperCase());

export const isOn = (reading: Reading | null | undefined) => Boolean(reading) && Number(reading!.value) !== 0;

export const formattedValue = (reading: Reading) => {
    switch (reading.name) {
    case 'pool temp':
    case 'spa temp':
    case 'ambient':
        return `${Math.trunc(reading.value)}°F`;
    case 'salt':
        return `${Math.trunc(reading.value)} ppm`;
    default:
        return String(reading.value);
    }
};

// MARK: equipment

export const GROUPS = [
    { id: 'heating', title: 'Heating' },
    { id: 'circulation', title: 'Circulation' },
    { id: 'features', title: 'Lights & Features' }
];

/**
 * Equipment the page can switch. Only buttons whose control bits are confirmed by captured
 * presses belong here. name is the button sent to PUT /devices/{name}/{state}; stateReading is
 * the reading that reports its state when that isn't the status bit of the same name.
 **/
export const EQUIPMENT = [
    // valve4 switches the heat pump between Manual Off and Auto Control
    { name: 'valve4', icon: 'heatWaves', tint: 'pink', group: 'heating', stateReading: 'valve4 mode', onText: 'Auto', offText: 'Manual Off' },
    // the heater key switches between Manual Off and Auto Control on the panel display
    { name: 'heater1', icon: 'flame', tint: 'orange', group: 'heating', stateReading: 'heater1 mode', onText: 'Auto', offText: 'Manual Off' },
    { name: 'filter', icon: 'fan', tint: 'blue', group: 'circulation' },
    // aux14 is labelled Spa Filter on this panel; it brings valve3 and aux1 with it
    { name: 'aux14', icon: 'bath', tint: 'cyan', group: 'circulation' },
    { name: 'lights', icon: 'lightbulb', tint: 'yellow', group: 'features' },
    // aux3 and aux5 are labelled Yard Lights and Blower on this panel
    { name: 'aux3', icon: 'lamp', tint: 'green', group: 'features' },
    { name: 'aux5', icon: 'wind', tint: 'mint', group: 'features' },
    {
        name: 'superchlorinate', icon: 'bubbles', tint: 'teal', group: 'features',
        confirmOn: {
            title: 'Start super chlorinating?',
            message: 'The chlorinator runs at full output until the controller ends the cycle or you turn it off.',
            action: 'Super Chlorinate'
        }
    }
].map((control) => ({ onText: 'On', offText: 'Off', ...control, title: displayName(control.name), stateName: control.stateReading || control.name }));

export type EquipmentControl = (typeof EQUIPMENT)[number];

export const controlsIn = (group: string) => EQUIPMENT.filter((control) => control.group === group);

export const stateText = (control: EquipmentControl, on: boolean) => on ? control.onText : control.offText;

/**
 * shown while the controller hasn't yet reported the requested state; short enough for a
 * half-width tile
 **/
export const pendingText = (control: EquipmentControl, on: boolean) => control.onText === 'On' ? `Turning ${stateText(control, on)}…` : `To ${stateText(control, on)}…`;

// MARK: heating

/**
 * The heater and heat pump. They're in series, so both heat whichever body the water flows to,
 * each toward its own setpoint for that body.
 **/
export const HEATING_DEVICES = [
    { id: 'heater1', title: 'Heater', controlName: 'heater1' },
    { id: 'heatpump', title: 'Heat Pump', controlName: 'valve4' }
];

export type HeatingDevice = (typeof HEATING_DEVICES)[number];

export const heatingDeviceFor = (controlName: string) => HEATING_DEVICES.find((device) => device.controlName === controlName) || null;

export const WATER_BODIES = [
    { id: 'pool', title: 'Pool', temperatureName: 'pool temp' },
    { id: 'spa', title: 'Spa', temperatureName: 'spa temp' }
];

export type WaterBody = (typeof WATER_BODIES)[number];

export const waterBody = (id: string) => WATER_BODIES.find((body) => body.id === id) || null;

/**
 * what the heater and heat pump are doing for bodyId, as the temperature card shows it: the
 * sources that are on, each with its control and whether it's producing heat, the highest
 * setpoint among them, and when the estimate says the water gets there ("7:30 PM", in the
 * server's time zone); null unless one is on and a pump sends water to that body
 **/
export const bodyHeating = (heating: HeatingStatus | null | undefined, bodyId: string, now = new Date()) => {
    const devices = heating && heating.devices ? heating.devices : {};
    const sources = HEATING_DEVICES
        .filter((device) => devices[device.id] && devices[device.id].enabled === true && devices[device.id].body === bodyId)
        .map((device) => ({
            ...device,
            control: EQUIPMENT.find((control) => control.name === device.controlName),
            heating: devices[device.id].heating === true,
            setpoint: devices[device.id].setpoint ?? null
        }));
    if (!sources.length) {
        return null;
    }
    const setpoints = sources.map((source) => source.setpoint).filter((setpoint) => typeof setpoint === 'number');
    const estimate = heating && heating.estimate;
    const ready = estimate && estimate.body === bodyId && estimate.status === 'ready' && estimate.readyAt
        ? taskTime(new Date(estimate.readyAt), now, estimate.timeZone)
        : null;
    return { sources, setpoint: setpoints.length ? Math.max(...setpoints) : null, ready };
};

/**
 * whether the water this body receives is waiting for an estimate: a pump sends water to it and
 * a heat source is, or may still turn out to be, heating it toward its setpoint
 **/
export const bodyEstimating = (heating: HeatingStatus | null | undefined, readings: Reading[], bodyId: string, startingPreheat = false) => {
    const find = (name: string) => readings.find((reading) => reading.name === name);
    const target = isOn(find('aux14')) ? 'spa' : isOn(find('filter')) ? (waterModeOf(readings) === 'spa' ? 'spa' : 'pool') : null;
    if (target !== bodyId) {
        return false;
    }
    const estimate = heating?.estimate;
    if (estimate && estimate.body === bodyId) {
        if ((estimate.status === 'ready' && estimate.readyAt) || estimate.status === 'unreachable') {
            return false;
        }
    }
    if (bodyId === 'spa' && startingPreheat) {
        return true;
    }
    const temperatureReading = find(bodyId === 'spa' ? 'spa temp' : 'pool temp');
    const devices = heating?.devices || {};
    return HEATING_DEVICES.some((source) => {
        const device = devices[source.id];
        const mode = find(source.id === 'heater1' ? 'heater1 mode' : 'valve4 mode')
            || (source.id === 'heatpump' ? find('valve4') : undefined);
        const enabled = typeof device?.enabled === 'boolean' ? device.enabled : mode ? isOn(mode) : null;
        if (enabled === false) {
            return false;
        }
        const current = Boolean(device && device.body === bodyId);
        const temperature = temperatureReading
            ? (temperatureReading.value > 0 ? temperatureReading.value : null)
            : (current ? device?.temperature : null);
        const setpoint = current && typeof device?.setpoint === 'number'
            ? device.setpoint
            : heating?.setpoints?.[bodyId]?.[source.id];
        if (typeof temperature !== 'number' || typeof setpoint !== 'number') {
            return true;
        }
        return temperature < setpoint;
    });
};

export const setpointOf = (heating: HeatingStatus | null | undefined, deviceId: string, bodyId: string) =>
    heating?.setpoints?.[bodyId] ? heating.setpoints[bodyId][deviceId] : undefined;

/**
 * What an equipment tile says. For the heater and heat pump, on is enabled and running is
 * producing heat; for everything else they're the same. heating is that device's entry from
 * GET /heating, or null.
 **/
export const tileState = (
    control: EquipmentControl | undefined,
    on: boolean,
    pending: boolean | undefined,
    heating: HeatingDeviceStatus | null | undefined,
    circulating?: boolean
) => {
    if (!control) {
        return { running: false, text: '—', targetSetpoint: null };
    }
    const isHeating = heatingDeviceFor(control.name) !== null;
    const pumpsOff = isHeating && (circulating === undefined ? Boolean(heating && !heating.body) : !circulating);
    const running = pumpsOff ? false : heating ? on && heating.heating === true : on;
    const target = on && !pumpsOff && pending === undefined && heating ? heating.setpoint ?? null : null;
    let text;
    if (pending !== undefined) {
        text = pendingText(control, pending);
    } else if (on && pumpsOff) {
        // Auto remains selected and starts heating when either pump starts.
        text = `${stateText(control, true)} · pump off`;
    } else if (!on || !heating) {
        text = stateText(control, on);
    } else if (!heating.body) {
        text = stateText(control, on);
    } else {
        const body = waterBody(heating.body);
        const water = body ? body.title.toLowerCase() : 'water';
        if (heating.heating) {
            text = `Heating ${water}`;
        } else if (heating.callingForHeat) {
            text = `Waiting · ${water}`;
        } else if (heating.temperature === null || heating.temperature === undefined) {
            text = `${stateText(control, true)} · ${water}`;
        } else {
            text = `${body ? body.title : 'Water'} at setpoint`;
        }
    }
    return { running, text, targetSetpoint: target };
};

// MARK: water flow

/**
 * where the water flows; the controller's spillover key steps through these in order
 **/
export const WATER_MODES = [
    { id: 'pool', title: 'Pool', summary: 'Water flows through the pool only.' },
    { id: 'spa', title: 'Spa', summary: 'Water flows through the spa only.' },
    { id: 'spillover', title: 'Spillover', summary: 'Pool water is pumped through the spa and spills back over into the pool.' }
] as const;

export type WaterModeId = typeof WATER_MODES[number]['id'];

export const waterModeInfo = (id: string) => WATER_MODES.find((mode) => mode.id === id) || null;

/**
 * the everyday jobs offered in place of single switches, each on while the switches behind it
 * are, as the server reads them
 **/
export const TASKS = [
    { id: 'pool', title: 'Pool', summary: 'Filter running, water in spillover', icon: 'waves', tint: 'blue' },
    { id: 'spaPreheat', title: 'Spa Preheat', summary: 'Spa filter, heater and heat pump', icon: 'thermometer', tint: 'orange' },
    { id: 'spaParty', title: 'Spa Party', summary: 'Spa preheat with the blower, and lights after dark', icon: 'bubbles', tint: 'pink' }
] as const;

export type TaskId = typeof TASKS[number]['id'];

export const taskInfo = (id: string) => TASKS.find((task) => task.id === id) || null;

/** whether `id` is on in GET /tasks's answer */
export const taskOn = (tasks: TasksState | null | undefined, id: string) => {
    if (!tasks) {
        return false;
    }
    const entry = tasks[id as keyof TasksState];
    return Boolean(entry && typeof entry === 'object' && 'on' in entry && entry.on);
};

/** a spa preheat waiting for its time, or null; not once it has started */
export const scheduledPreheat = (tasks: TasksState | null | undefined): ScheduledPreheat | null =>
    tasks?.spaPreheat && !tasks.spaPreheat.on && tasks.spaPreheat.scheduled
        ? tasks.spaPreheat.scheduled
        : null;

/** "7:30 PM", or "Sat 7:30 AM" when it isn't the same day as now; in timeZone if given */
export const taskTime = (date: Date, now = new Date(), timeZone?: string) => {
    const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone });
    const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone });
    return day(date) === day(now)
        ? time
        : `${date.toLocaleDateString(undefined, { weekday: 'short', timeZone })} ${time}`;
};

/** the lights a task row offers once it's dark at the pool */
export const NIGHT_LIGHTS = ['lights', 'aux3'];

/** { ready: "Ready by 7:30 PM", start: "Starts about 6:00 PM" } for a scheduled preheat */
export const scheduleText = (scheduled: ScheduledPreheat | null | undefined, now = new Date()) => {
    if (!scheduled) {
        return { ready: '', start: '' };
    }
    const readyAt = new Date(scheduled.readyAt);
    const startAt = new Date(scheduled.startAt);
    return {
        ready: `Ready by ${taskTime(readyAt, now)}`,
        start: startAt <= now ? 'Starting now' : `Starts about ${taskTime(startAt, now)}`
    };
};

/**
 * spillover if that switch is on, otherwise spa if it is, otherwise pool; unknown until the
 * server has reported the pool switch
 **/
export const waterModeOf = (readings: Reading[]) => {
    const reading = (name: string) => readings.find((r) => r.name === name);
    if (isOn(reading('spillover'))) {
        return 'spillover';
    }
    if (isOn(reading('spa'))) {
        return 'spa';
    }
    return reading('pool') ? 'pool' : null;
};

// MARK: measurements

const MEASUREMENT_ORDER = ['pool temp', 'spa temp', 'ambient', 'salt'];

/**
 * Each sensor sits just downstream of its pump, so its reading is current only while that runs:
 * the pool's is the filter pump; the spa's is the spa filter (aux14 here), whatever the flow.
 **/
export const PUMP_FOR_TEMPERATURE: Record<string, string> = { 'pool temp': 'filter', 'spa temp': 'aux14' };

/**
 * every measurement always has a slot, so the card keeps its shape while readings arrive; pool
 * and spa are dimmed, as stale readings, while their pumps are off
 **/
export const measurement = (readings: Reading[], name: string) => {
    const find = (n: string) => readings.find((r) => r.name === n);
    const reading = find(name);
    const pump = PUMP_FOR_TEMPERATURE[name];
    return {
        name,
        title: displayName(name),
        value: reading ? formattedValue(reading) : (name === 'salt' ? '-- ppm' : '--°F'),
        isDimmed: Boolean(pump) && !isOn(find(pump))
    };
};

export const measurements = (readings: Reading[]) => MEASUREMENT_ORDER.map((name) => measurement(readings, name));

// MARK: weather

export const WEATHER_CONDITIONS: Record<string, { title: string; icon: string }> = {
    sunny: { title: 'Sunny', icon: 'sun' },
    'partly-cloudy': { title: 'Partly Cloudy', icon: 'cloudSun' },
    cloudy: { title: 'Cloudy', icon: 'cloud' },
    fog: { title: 'Fog', icon: 'cloudFog' },
    rain: { title: 'Rain', icon: 'cloudRain' },
    snow: { title: 'Snow', icon: 'snowflake' },
    storm: { title: 'Storms', icon: 'cloudLightning' }
};

const degrees = (value: number | null | undefined) => typeof value === 'number' ? `${Math.round(value)}°` : '--°';

/**
 * what the main page shows of today's forecast; null while there's nothing to show, as before
 * an admin sets a zip code
 **/
export const weatherSummary = (weather: WeatherForecast | null | undefined) => {
    if (!weather || !weather.configured || !weather.today) {
        return null;
    }
    const { today } = weather;
    const condition = (today.condition && WEATHER_CONDITIONS[today.condition]) || { title: 'Today', icon: 'cloud' };
    const rain = typeof today.precipitationProbability === 'number' && today.precipitationProbability >= 30
        ? `${Math.round(today.precipitationProbability)}% chance of rain`
        : null;
    return {
        title: condition.title,
        icon: condition.icon,
        highLow: `${degrees(today.high)} / ${degrees(today.low)}`,
        place: weather.location ? weather.location.placeName : null,
        rain,
        isStale: Boolean(weather.stale)
    };
};

// MARK: accounts

/**
 * What an account may do. Each role can do everything the one before it can. The server's user
 * role is shown as Operator, so the word doesn't also mean "an account".
 **/
export const ROLES = [
    { id: 'viewer', title: 'Viewer', withArticle: 'a viewer', summary: 'Viewers can see everything and change their own password.' },
    { id: 'user', title: 'Operator', withArticle: 'an operator', summary: 'Operators can also change equipment, water flow and panel settings.' },
    { id: 'admin', title: 'Admin', withArticle: 'an admin', summary: 'Admins can also manage accounts, restart the server and factory reset.' }
] as const;

export type RoleId = typeof ROLES[number]['id'];

export const roleInfo = (id: string) => ROLES.find((role) => role.id === id) || null;
export const canControl = (role: string | null | undefined) => role === 'user' || role === 'admin';
export const isAdmin = (role: string | null | undefined) => role === 'admin';

export const DEFAULT_ADMIN = 'admin';
export const MINIMUM_PASSWORD_LENGTH = 12;
/** how long a guest lasts unless an admin picks otherwise, as the server has it */
export const GUEST_DAYS = 7;

/**
 * the link in a guest's QR code: this page at origin, which signs the guest in with its one-time
 * code to set a password, or, once it has one, asks for it. Path form so a phone’s camera can
 * open the Pool Status app (via the join page) as well as the browser. The app reads the
 * server’s address from it too.
 **/
export const guestLink = (origin: string, account: { email: string; setupCode?: string | null }) => {
    const params = new URLSearchParams({ name: account.email });
    if (account.setupCode) {
        params.set('code', account.setupCode);
    }
    return `${origin.replace(/\/$/, '')}/join?${params}`;
};

const asDate = (value: unknown) => value ? new Date(value as string | number | Date) : null;

/**
 * the line under an account in the list, and whether it's a warning: archived, a guest that
 * hasn't used its link yet, or when it expires
 **/
export const accountNote = (
    account: { archivedAt?: unknown; mustChangeCredentials?: boolean; guest?: boolean; setupCode?: string | null; expiresAt?: unknown },
    { relative, formatDate }: { relative: (date: Date | number, now?: number) => string; formatDate: (date: Date | number) => string },
    now = new Date()
) => {
    const archivedAt = asDate(account.archivedAt);
    if (archivedAt) {
        return { text: `Archived ${formatDate(archivedAt)}`, warning: false };
    }
    if (account.mustChangeCredentials && !account.guest) {
        return { text: 'Not set up yet', warning: true };
    }
    const parts = [];
    if (account.guest) {
        parts.push(account.setupCode ? 'Guest · hasn’t used the link yet' : 'Guest');
    }
    const expiresAt = asDate(account.expiresAt);
    if (expiresAt) {
        parts.push(`expires ${relative(expiresAt, now.getTime())}`);
    }
    return parts.length ? { text: parts.join(' · '), warning: false } : null;
};

/**
 * the builds in use: this page's web service, the pool server, and the API version it serves;
 * a dash for any not known, as from a server that is down or too old to say
 **/
export const aboutLine = (webCommit: string | null | undefined, serverInfo: SystemInfo | null | undefined) => {
    const known = (value: string | null | undefined) => value || '—';
    return `Web ${known(webCommit)} · Server ${known(serverInfo && serverInfo.commit)} · API ${known(serverInfo && serverInfo.apiVersion)}`;
};

/**
 * why a new password and its confirmation can't be used yet, once something has been typed
 **/
export const passwordProblem = (password: string, confirmation: string) => {
    if (password && password.length < MINIMUM_PASSWORD_LENGTH) {
        return `Use at least ${MINIMUM_PASSWORD_LENGTH} characters.`;
    }
    if (confirmation && confirmation !== password) {
        return 'The passwords don’t match.';
    }
    return null;
};

export const passwordAcceptable = (password: string, confirmation: string) =>
    password.length >= MINIMUM_PASSWORD_LENGTH && password === confirmation;

// MARK: sign-in services

/**
 * what the server's answer at #/signin/complete means: a ticket to trade for a token, or a title
 * and message to show
 **/
export interface SignInCompleteOutcome {
    ticket?: string;
    title?: string;
    message?: string;
    failed?: boolean;
    linked?: boolean;
}

export const signInOutcome = (params: URLSearchParams): SignInCompleteOutcome => {
    const provider = params.get('provider') || 'the service';
    const ticket = params.get('ticket');
    if (ticket) {
        return { ticket };
    }
    switch (params.get('status')) {
    case 'pending':
        return { title: 'Waiting for Approval', message: `Your request to sign in with ${provider} was sent to the pool’s admin. Sign in again once they’ve approved it.` };
    case 'denied':
        return { title: 'Not Allowed', message: `This ${provider} account isn’t allowed to sign in here.`, failed: true };
    case 'refused':
        return { title: 'Invitation Needed', message: 'This pool only lets in people an admin has invited. Ask an admin to invite your email address, then sign in again.', failed: true };
    case 'cancelled':
        return { title: 'Sign-In Cancelled', message: 'You didn’t finish signing in.' };
    case 'linked':
        return { title: 'Service Linked', message: `You can sign in with ${provider} from now on.`, linked: true };
    default:
        return { title: 'Couldn’t Sign In', message: params.get('error') || 'The sign-in didn’t complete. Try again.', failed: true };
    }
};

/**
 * the names of how an account signs in, with services' ids replaced by their names
 **/
export const methodNames = (methods: string[] | null | undefined, providers: AuthProvider[] = []) => (methods || []).map((method) => {
    if (method === 'password') {
        return 'Password';
    }
    const provider = providers.find((p) => p.id === method);
    return provider ? provider.displayName : method;
});

/**
 * ready-made settings for common services; trustEmail says whether their verified addresses
 * may redeem invitations
 **/
export const SERVICE_PRESETS = [
    { id: 'google', displayName: 'Google', kind: 'oidc', issuer: 'https://accounts.google.com', trustEmail: true },
    { id: 'microsoft', displayName: 'Microsoft', kind: 'oidc', issuer: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0', trustEmail: false },
    { id: 'apple', displayName: 'Apple', kind: 'apple', issuer: 'https://appleid.apple.com', trustEmail: true },
    { id: '', displayName: '', kind: 'oidc', issuer: '', trustEmail: false, other: true }
];

// MARK: event log

/**
 * the event log's filter buttons, each covering one or more of the server's event types
 **/
export const EVENT_KINDS = [
    { id: 'equipment', title: 'Equipment', icon: 'toggle', tint: 'blue', serverTypes: ['status'] },
    { id: 'readings', title: 'Readings', icon: 'thermometer', tint: 'teal', serverTypes: ['info'] },
    { id: 'keypad', title: 'Panel Keys', icon: 'keyboard', tint: 'indigo', serverTypes: ['control'] },
    { id: 'actions', title: 'User Actions', icon: 'user', tint: 'green', serverTypes: ['action'] },
    { id: 'protocolErrors', title: 'Communication Errors', icon: 'warning', tint: 'orange', serverTypes: ['failed', 'unrecognized'] }
];

export type EventKind = (typeof EVENT_KINDS)[number];

export const eventKindOf = (serverType: string): EventKind =>
    EVENT_KINDS.find((kind) => kind.serverTypes.includes(serverType)) || EVENT_KINDS[EVENT_KINDS.length - 1];

/**
 * starts on what people did and what the equipment did; readings change often enough to bury
 * those, and communication errors are for diagnosing the connection
 **/
export const DEFAULT_EVENT_KINDS = ['equipment', 'actions'];

// MARK: panel

export const PANEL_KEYS: Record<string, { title: string; label: string }> = {
    menu: { title: 'Menu', label: 'Menu' },
    left: { title: 'Left', label: '<' },
    right: { title: 'Right', label: '>' },
    minus: { title: 'Minus', label: '−' },
    plus: { title: 'Plus', label: '+' }
};

/** the heat sources the heating rules cover, as the settings and the estimates name them */
export const HEATING_SOURCES = [
    { id: 'heater', device: 'heater1', title: 'Heater' },
    { id: 'heatPump', device: 'heatpump', title: 'Heat Pump' }
];

/**
 * whether the heating model in use learned how fast `source` ('heater' or 'heatPump') warms
 * `body`: { learned: °F per hour }, or { why } its rule stands in
 **/
export interface RateBasis {
    learned?: number;
    why?: string;
}

export const rateBasis = (model: HeatingModel | null | undefined, body: string, source: string): RateBasis => {
    if (!model) {
        return { why: 'No model has been saved yet.' };
    }
    const learned = model.bodies ? model.bodies[body as 'pool' | 'spa'] : null;
    if (!learned || !learned.available) {
        const reason = learned && learned.reason ? learned.reason : 'the model in use has nothing for this water';
        return { why: `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.` };
    }
    if (source === 'heater') {
        return typeof learned.heater === 'number' ? { learned: learned.heater } : { why: 'History doesn’t show the heater warming this water.' };
    }
    return learned.heatPump ? { learned: learned.heatPump.base } : { why: 'History doesn’t show the heat pump warming this water.' };
};

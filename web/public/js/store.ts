// The pool's state as the page shows it: readings, heating, the connection and the sign-in.

import { ApiError, isAbort, toDate, toReading } from './api.js';
import type { ChlorinatorStatus } from './api.js';import {
    canControl,
    isAdmin,
    isOn,
    stateText,
    heatingDeviceFor,
    waterModeOf,
    waterModeInfo,
    taskInfo,
    taskOn,
    scheduledPreheat,
    type EquipmentControl,
    type WaterModeId
} from './model.js';
import * as prefs from './prefs.js';
import type {
    ConnectionState,
    Credentials,
    HeatingDeviceStatus,
    HeatingStatus,
    LiveReadingsPush,
    LiveEventEntry,
    MaintenanceJob,
    Reading,
    ReprocessRun,
    SignInResult,
    SystemSettings,
    SystemSettingsUpdate,
    TasksState,
    WeatherForecast
} from './types.js';
import { errorMessageOf } from './types.js';
import type { LiveConnection } from './live.js';
import type { HistoryResponse } from './types.js';

/**
 * API surface the store needs. Production passes Client; tests pass Partial fakes via asStoreClient.
 * Index signature removed so method return types stay generic-friendly.
 **/
export type StoreClient = {
    fetchChlorinator?(token: string): Promise<ChlorinatorStatus | null>;
    setChlorinator?(percent: number, token: string, keepalive?: boolean): Promise<ChlorinatorStatus>;
    fetchStatus(token: string): Promise<Reading[]>;
    fetchHeating(token: string): Promise<HeatingStatus | null>;
    fetchTasks(token: string): Promise<TasksState | null>;
    fetchWeather(token: string): Promise<WeatherForecast | null>;
    setDevice(name: string, on: boolean, token: string): Promise<unknown>;
    setWaterMode(mode: string, token: string): Promise<unknown>;
    setTask(task: string, on: boolean, readyAt: Date | string | null | undefined, token: string): Promise<TasksState>;
    setSetpoint(degrees: number, device: string, body: string, token: string): Promise<unknown>;
    signIn(email: string, password: string): Promise<SignInResult>;
    signInWithTicket(ticket: string): Promise<SignInResult>;
    changeCredentials(name: string, password: string, token: string): Promise<SignInResult>;
    fetchAccount(token: string): Promise<{ email: string; role: string; methods?: string[] }>;
    signOut(token: string): Promise<unknown>;
    signInAsGuest(name: string, code: string): Promise<SignInResult>;
    fetchHistory(names: string[], from: Date | string | number, to: Date | string | number, opts: { token: string; signal?: AbortSignal; maxPoints?: number; resolution?: number }): Promise<HistoryResponse>;
    startReprocess(
        request: { from: Date | string | number; to: Date | string | number; eventTypes?: string[]; dryRun?: boolean },
        token: string
    ): Promise<ReprocessRun & { from?: Date | null; to?: Date | null; through?: Date | null }>;
    fetchReprocess(token: string): Promise<ReprocessRun | null>;
    fetchSettings(token: string): Promise<SystemSettings>;
    updateSettings(changes: SystemSettingsUpdate, token: string): Promise<SystemSettings>;
    fetchJobs(token: string): Promise<MaintenanceJob[]>;
    runJob(name: string, token: string): Promise<MaintenanceJob>;
    factoryReset(token: string): Promise<string | unknown>;
    restartServer(token: string): Promise<unknown>;
};

/** cast a test fake (or Client) to StoreClient without an any escape hatch at each call site */
export const asStoreClient = <T extends object>(client: T): StoreClient => client as unknown as StoreClient;

export const REFRESH_SECONDS = 15;
// while live updates arrive, polling only catches anything they missed
export const LIVE_REFRESH_SECONDS = 60;
// the server fetches the forecast every half hour, so the page needn't ask on every refresh
export const WEATHER_REFRESH_SECONDS = 300;
export const DEFAULT_RECONNECT_SECONDS = 30;
export const RECONNECT_CHOICES = [10, 30, 60, 120, 300];
// how long to keep polling for the controller to report a requested change
// Live USB-RS485 often needs a keep-alive retry before the panel accepts a key; 15s was too
// short against the simulator's instant confirm.
const CONFIRMATION_TIMEOUT_MS = 45000;
// longer than for a switch, since stepping to a water flow mode may take two presses
const WATER_MODE_TIMEOUT_MS = 45000;
const CONFIRMATION_POLL_MS = 1000;
// while live, how many confirmation polls' time to wait for a push before asking anyway
const LIVE_CONFIRMATION_POLLS = 5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// what's kept of a sign-in: methods lists password and the services the account signs in with
const signedInAs = (result: SignInResult): Credentials => ({
    email: result.email,
    token: result.token,
    role: result.role || null,
    methods: Array.isArray(result.methods) ? result.methods : null
});

export class StatusStore {
    client: StoreClient;
    readings: Reading[];
    heating: HeatingStatus | null;
    chlorinator: ChlorinatorStatus | null = null;
    weather: WeatherForecast | null;
    tasks: TasksState | null;
    pendingTasks: Record<string, boolean>;
    weatherCheckedAt: number;
    lastRefresh: Date | null;
    errorMessage: string | null;
    isLoading: boolean;
    connection: ConnectionState;
    connectionFailure: string | null;
    nextAttempt: Date | null;
    credentials: Credentials | null;
    signInExpired: boolean;
    commissioning: (Credentials & { guest?: boolean }) | null;
    pending: Record<string, boolean>;
    pendingWaterMode: string | null;
    confirmedChanges: number;
    accountChecked: boolean;
    listeners: Set<(store: StatusStore) => void>;
    notifyQueued: boolean;
    pollGeneration: number;
    wakePoll: (() => void) | null;
    pollSleep: ((ms: number) => Promise<void>) | null | undefined;
    confirmationPollMs: number;
    isLive: boolean;
    live: Pick<LiveConnection, 'start' | 'stop'> & {
        onEvent: LiveConnection['onEvent'] | null;
        onStateChange: LiveConnection['onStateChange'] | null;
    } | null;
    pushWaiters: Set<(pushed?: boolean) => void>;
    pushesApplied: number;
    /** Event Log views that want each new row as it is saved */
    liveEventListeners: Set<(event: LiveEventEntry & { timestamp: Date | null }) => void>;
    /**
     * live, a LiveConnection, pushes changes as the controller reports them; without it, or while
     * it can't reach the server, the store polls
     **/
    constructor(client: StoreClient | object, { pollSleep, confirmationPollMs = CONFIRMATION_POLL_MS, live = null }: {
        pollSleep?: StatusStore['pollSleep'];
        confirmationPollMs?: number;
        live?: StatusStore['live'];
    } = {}) {
        this.client = asStoreClient(client);
        this.readings = [];
        // setpoints and what the heater and heat pump are doing; null from a server without them
        this.heating = null;
        // today's forecast; null until it's been asked for or from a server without weather
        this.weather = null;
        // whether each task is on, and a spa preheat waiting for its time; null from a server without tasks
        this.tasks = null;
        // the state asked for each task the controller hasn't confirmed yet
        this.pendingTasks = {};
        this.weatherCheckedAt = 0;
        this.lastRefresh = null;
        this.errorMessage = null;
        this.isLoading = false;
        this.connection = 'connecting';
        // why the last attempt to reach the server failed
        this.connectionFailure = null;
        // when the next reconnection attempt is due, while disconnected
        this.nextAttempt = null;
        this.credentials = prefs.read('credentials', null);
        // true once the server has stopped accepting the saved sign-in, until the next sign-in,
        // so the sign-in page can say why it's showing
        this.signInExpired = false;
        // the default admin account, signed in but not yet renamed; its token only works for
        // commissioning, so it isn't saved
        this.commissioning = null;
        // requested state for controls the controller hasn't confirmed yet
        this.pending = {};
        this.pendingWaterMode = null;
        // counts changes the controller has confirmed
        this.confirmedChanges = 0;
        // whether the saved account's role has been checked with the server since the page opened
        this.accountChecked = false;
        this.listeners = new Set();
        this.notifyQueued = false;
        this.pollGeneration = 0;
        this.wakePoll = null;
        this.pollSleep = pollSleep;
        this.confirmationPollMs = confirmationPollMs;
        // whether live updates are arriving
        this.isLive = false;
        this.pushWaiters = new Set();
        // counts pushes, so a refresh that asked before one doesn't put back what it replaced
        this.pushesApplied = 0;
        this.liveEventListeners = new Set();
        this.live = live;
        if (live) {
            live.onEvent = (name, data) => this.receivePush(name, data);
            live.onStateChange = (isLive) => this.liveChanged(isLive);
        }

        prefs.watch((key: string) => {
            if (key === 'credentials') {
                this.credentials = prefs.read('credentials', null);
                this.accountChecked = false;
                this.changed();
            }
        });
    }

    subscribe(listener: (store: StatusStore) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** hears each new event-log row the server pushes; returns an unsubscribe */
    onLiveEvent(listener: (event: LiveEventEntry & { timestamp: Date | null }) => void) {
        this.liveEventListeners.add(listener);
        return () => this.liveEventListeners.delete(listener);
    }

    changed() {
        if (this.notifyQueued) {
            return;
        }
        this.notifyQueued = true;
        queueMicrotask(() => {
            this.notifyQueued = false;
            this.listeners.forEach((listener) => listener(this));
        });
    }

    // MARK: derived state

    get isConnected() {
        return this.connection === 'connected';
    }

    get role() {
        return this.credentials ? this.credentials.role || null : null;
    }

    /** signed in with a role that may change equipment and press panel keys */
    get canControl() {
        return canControl(this.role);
    }

    get isAdmin() {
        return isAdmin(this.role);
    }

    get waterMode() {
        return waterModeOf(this.readings);
    }

    get needsAttention() {
        return isOn(this.reading('check system'));
    }

    /** what the panel says is wrong, as "Low Salt"; null before it has said, or from an older server */
    get checkSystemReason() {
        const reason = this.reading('check system reason');
        return this.needsAttention && reason && reason.value > 0 && reason.message ? reason.message : null;
    }

    get lastSwitchChange() {
        const status = this.readings.find((reading) => reading.category === 'status');
        return status ? status.timestamp : null;
    }

    get reconnectSeconds() {
        return prefs.read('reconnectSeconds', DEFAULT_RECONNECT_SECONDS);
    }

    /** the account last signed in, kept after signing out so the sign-in page can offer it again */
    get lastAccountName() {
        return prefs.read('lastAccount', null);
    }

    reading(name: string) {
        return this.readings.find((reading) => reading.name === name);
    }

    /** the state the controller last reported; a requested change shows only once it's confirmed */
    isOn(control: EquipmentControl | undefined) {
        if (control?.name === 'valve4') {
            // older servers report the heat pump only through its status bit
            return isOn(this.reading(control.stateName) || this.reading(control.name));
        }
        return control ? isOn(this.reading(control.stateName)) : false;
    }

    pendingState(name: string) {
        return this.pending[name];
    }

    /** what the heater or heat pump behind control is doing; null for other equipment */
    heatingFor(control: EquipmentControl): HeatingDeviceStatus | null {
        const device = heatingDeviceFor(control.name);
        return device && this.heating?.devices ? this.heating.devices[device.id] || null : null;
    }

    // MARK: polling

    /**
     * refreshes every REFRESH_SECONDS while connected, or LIVE_REFRESH_SECONDS while live updates
     * arrive; after losing the server, retries every reconnectSeconds. Starting again, as from
     * Retry, restarts the cycle at once.
     **/
    startPolling() {
        this.stopPolling();
        if (this.live) {
            this.live.start();
        }
        const generation = this.pollGeneration;
        const run = async () => {
            while (generation === this.pollGeneration) {
                this.nextAttempt = null;
                await this.refresh();
                if (generation !== this.pollGeneration) {
                    return;
                }
                if (this.isConnected && this.credentials && !this.accountChecked) {
                    await this.refreshAccount();
                }
                const wait = !this.isConnected ? this.reconnectSeconds : this.isLive ? LIVE_REFRESH_SECONDS : REFRESH_SECONDS;
                if (this.connection === 'disconnected') {
                    this.nextAttempt = new Date(Date.now() + wait * 1000);
                    this.changed();
                }
                await this.waitForNextPoll(wait * 1000);
            }
        };
        run();
    }

    stopPolling() {
        this.pollGeneration += 1;
        this.nextAttempt = null;
        if (this.live) {
            this.live.stop();
        }
        if (this.wakePoll) {
            this.wakePoll();
        }
    }

    // MARK: live updates

    liveChanged(isLive: boolean) {
        this.isLive = isLive;
        // refresh at once: joining may have missed a change, and losing the live updates means
        // polling more often again, or finding the server is gone
        if (this.wakePoll) {
            this.wakePoll();
        }
        this.changed();
    }

    receivePush(name: string, data: unknown) {
        if (name === 'readings' && data && typeof data === 'object' && Array.isArray((data as LiveReadingsPush).readings)) {
            this.applyReadings((data as LiveReadingsPush).readings.map(toReading));
        } else if (name === 'heating' && data && typeof data === 'object') {
            this.heating = data as StatusStore['heating'];
            this.pushesApplied += 1;
            this.changed();
        } else if (name === 'chlorinator' && data && typeof data === 'object') {
            this.chlorinator = data as ChlorinatorStatus;
            this.pushesApplied += 1;
            this.changed();
        } else if (name === 'tasks' && data && typeof data === 'object') {
            this.tasks = data as TasksState;
            this.pushesApplied += 1;
            // a task is confirmed by this push rather than the readings before it
            this.pushWaiters.forEach((wake) => wake(true));
            this.changed();
        } else if ((name === 'eventLog' || name === 'event') && data && typeof data === 'object' && typeof (data as LiveEventEntry).id === 'string') {
            const raw = data as LiveEventEntry;
            const entry = { ...raw, timestamp: toDate(raw.timestamp as string | number | Date | null | undefined) };
            this.liveEventListeners.forEach((listener) => listener(entry));
        }
    }

    /** replaces the readings the push carries, keeping the rest as they were */
    applyReadings(pushed: Reading[]) {
        const byName = new Map(pushed.map((reading) => [reading.name, reading]));
        const readings = this.readings.map((reading) => {
            const replacement = byName.get(reading.name);
            byName.delete(reading.name);
            return replacement || reading;
        });
        this.readings = readings.concat([...byName.values()] as Reading[]);
        this.lastRefresh = new Date();
        this.pushesApplied += 1;
        this.markConnected();
        this.pushWaiters.forEach((wake) => wake(true));
        this.changed();
    }

    /** true when a push arrives within ms, false otherwise */
    nextPush(ms: number): Promise<boolean | undefined> {
        return new Promise((resolve) => {
            const wake = (pushed?: boolean) => {
                clearTimeout(timer);
                this.pushWaiters.delete(wake);
                resolve(pushed);
            };
            const timer = setTimeout(() => wake(false), ms);
            this.pushWaiters.add(wake);
        });
    }

    waitForNextPoll(ms: number) {
        if (this.pollSleep) {
            return this.pollSleep(ms);
        }
        return new Promise<void>((resolve) => {
            const timer = setTimeout(done, ms);
            const self = this;
            function done() {
                clearTimeout(timer);
                self.wakePoll = null;
                resolve();
            }
            this.wakePoll = done;
        });
    }

    /**
     * replaces every reading with the server's current values; on failure the previous readings
     * stay on screen, marked stale by connection or errorMessage
     **/
    async refresh() {
        const token = this.credentials && this.credentials.token;
        if (!token) {
            // nothing from the pool without a signed-in account
            this.isLoading = false;
            this.changed();
            return;
        }
        this.isLoading = true;
        this.changed();
        const pushesBefore = this.pushesApplied;
        try {
            // heating is extra detail; a server that doesn't offer it still counts as connected
            const heating = this.client.fetchHeating(token).catch(() => null);
            // and so are tasks
            const tasks = this.client.fetchTasks(token).catch(() => null);
            const chlorinator = this.client.fetchChlorinator
                ? this.client.fetchChlorinator(token).catch(() => this.chlorinator)
                : Promise.resolve(null);
            // weather is extra detail too; a failed check keeps the last forecast and, like a
            // successful one, waits before asking again, so a server without weather isn't pestered
            const weather = Date.now() - this.weatherCheckedAt >= WEATHER_REFRESH_SECONDS * 1000
                ? this.client.fetchWeather(token).catch(() => this.weather).then((answer) => {
                    this.weatherCheckedAt = Date.now();
                    return answer;
                })
                : null;
            const readings = await this.client.fetchStatus(token);
            const fetchedHeating = await heating;
            const fetchedTasks = await tasks;
            const fetchedChlorinator = await chlorinator;
            if (this.pushesApplied === pushesBefore) {
                this.readings = readings;
                this.chlorinator = fetchedChlorinator;
                this.heating = fetchedHeating;
                this.tasks = fetchedTasks;
            }
            if (weather) {
                this.weather = await weather;
            }
            this.lastRefresh = new Date();
            this.errorMessage = null;
            this.markConnected();
        } catch (error) {
            this.handle(error);
        } finally {
            this.isLoading = false;
            this.changed();
        }
    }

    // MARK: accounts

    async signIn(email: string, password: string) {
        const result = await this.client.signIn(email, password);
        const signedIn = signedInAs(result);
        this.markConnected();
        if (result.mustChangeCredentials === true) {
            this.commissioning = signedIn;
            this.changed();
            return;
        }
        this.save(signedIn);
    }

    /** finishes a sign-in through a service with the ticket it came back with */
    async signInWithTicket(ticket: string) {
        const result = await this.client.signInWithTicket(ticket);
        this.markConnected();
        this.save(signedInAs(result));
    }

    /** whether the signed-in account has a password; true until the server has said */
    get hasPassword() {
        const methods = this.credentials && this.credentials.methods;
        return !methods || methods.includes('password');
    }

    /**
     * signs a guest in with the code from its link; like the default admin, it must set a
     * password before anything else, which commission does
     **/
    async signInAsGuest(name: string, code: string) {
        const result = await this.client.signInAsGuest(name, code);
        this.markConnected();
        this.commissioning = { ...signedInAs(result), guest: true };
        this.changed();
    }

    /**
     * renames the default admin account and sets its password, or sets a guest's first password,
     * then signs in as the account
     **/
    async commission(name: string, password: string) {
        if (!this.commissioning) {
            return;
        }
        const result = await this.client.changeCredentials(name, password, this.commissioning.token);
        this.commissioning = null;
        this.save(signedInAs(result));
    }

    cancelCommissioning() {
        this.commissioning = null;
        this.changed();
    }

    /**
     * sets a new password once current proves who is asking; the server signs the account out
     * everywhere else, so this keeps the new token it returns
     **/
    async changePassword(current: string, password: string) {
        const credentials = this.requireCredentials();
        let verified;
        try {
            verified = await this.client.signIn(credentials.email, current);
        } catch (error) {
            if (error instanceof ApiError && error.kind === 'unauthorized') {
                throw new Error('Your current password isn’t correct.');
            }
            throw error;
        }
        const result = await this.client.changeCredentials(credentials.email, password, verified.token);
        this.save({ ...signedInAs(result), role: result.role || credentials.role });
    }

    /** asks the server for the signed-in account's current role, which an admin may have changed */
    async refreshAccount() {
        const credentials = this.credentials;
        if (!credentials) {
            return;
        }
        try {
            const account = await this.client.fetchAccount(credentials.token);
            this.save(signedInAs({ ...account, token: credentials.token }));
        } catch (error) {
            if (error instanceof ApiError && error.kind === 'unauthorized') {
                this.expire();
            }
        }
    }

    /** forgets the sign-in; with endSession, also ends the session on the server */
    signOut({ endSession = false } = {}) {
        if (endSession && this.credentials) {
            this.client.signOut(this.credentials.token).catch(() => {});
        }
        this.forget();
        this.signInExpired = false;
        this.changed();
    }

    /** forgets a sign-in the server no longer accepts, as after a password change elsewhere */
    expire() {
        this.forget();
        this.signInExpired = true;
        this.changed();
    }

    forget() {
        // sign-ins saved before the account was remembered on its own
        if (this.credentials) {
            prefs.write('lastAccount', this.credentials.email);
        }
        prefs.remove('credentials');
        this.credentials = null;
        this.accountChecked = false;
        // drop any live session that was using the old token
        if (this.live && this.live.isLive) {
            this.live.stop();
            this.live.start();
        }
    }

    save(credentials: Credentials) {
        prefs.write('credentials', credentials);
        prefs.write('lastAccount', credentials.email);
        this.credentials = credentials;
        this.accountChecked = Boolean(credentials.role);
        this.signInExpired = false;
        // reconnect live with the new token (or join for the first time after sign-in)
        if (this.live) {
            this.live.stop();
            this.live.start();
        }
        this.changed();
    }

    requireCredentials() {
        if (!this.credentials) {
            throw new ApiError('unauthorized');
        }
        return this.credentials;
    }

    // MARK: administration

    /**
     * erases the server's history and accounts; every account is gone afterwards, so this signs
     * out. Returns the server's description of the result.
     **/
    async factoryReset() {
        const message = await this.client.factoryReset(this.requireCredentials().token);
        this.signOut();
        this.readings = [];
        this.changed();
        return message;
    }

    async restartServer() {
        await this.client.restartServer(this.requireCredentials().token);
    }

    serverSettings() {
        return this.adminRequest((token) => this.client.fetchSettings(token));
    }

    async updateServerSettings(changes: SystemSettingsUpdate) {
        const settings = await this.adminRequest((token) => this.client.updateSettings(changes, token));
        if ('zipCode' in changes || 'timeZone' in changes) {
            // the server fetches the new forecast straight away; the next refresh picks it up
            this.weatherCheckedAt = 0;
            if (!settings.location) {
                this.weather = null;
            }
        }
        return settings;
    }

    maintenanceJobs() {
        return this.adminRequest((token) => this.client.fetchJobs(token));
    }

    /** runs a maintenance job now; resolves with how the run went */
    runMaintenanceJob(name: string) {
        return this.adminRequest((token) => this.client.runJob(name, token));
    }

    /** starts reading stored frames again; resolves with the run, which goes on in the server */
    startReprocess(request: Parameters<StoreClient['startReprocess']>[0]) {
        return this.adminRequest((token) => this.client.startReprocess(request, token));
    }

    /** the reprocessing run under way or the last one, or null */
    reprocessRun() {
        return this.adminRequest((token) => this.client.fetchReprocess(token));
    }

    /** a request needing the admin role; a rejected token signs out */
    async adminRequest<T>(request: (token: string) => Promise<T>) {
        try {
            return await request(this.requireCredentials().token);
        } catch (error) {
            if (error instanceof ApiError && error.kind === 'unauthorized' && this.credentials) {
                this.expire();
            }
            throw error;
        }
    }

    // MARK: control

    /**
     * requests the change, then polls status until the controller reports it or the
     * confirmation timeout passes
     **/
    async setControl(control: EquipmentControl | undefined, on: boolean) {
        if (!control) {
            return;
        }
        if (!this.credentials) {
            this.errorMessage = new ApiError('unauthorized').message;
            this.changed();
            return;
        }
        this.pending = { ...this.pending, [control.name]: on };
        this.changed();
        try {
            await this.client.setDevice(control.name, on, this.credentials.token);
            const confirmed = await this.awaitConfirmation(() => this.isOn(control) === on, CONFIRMATION_TIMEOUT_MS);
            if (confirmed === false) {
                this.errorMessage = `The controller hasn’t switched ${control.title} to ${stateText(control, on)} yet.`;
            }
        } catch (error) {
            await this.handleControlError(error, 'Sign in again to control equipment.', 'Your account can’t change equipment.');
        } finally {
            const { [control.name]: _, ...rest } = this.pending; // eslint-disable-line no-unused-vars
            this.pending = rest;
            this.changed();
        }
    }

    /**
     * turns a task on or off, then waits for the controller to report its switches; a spa
     * preheat with readyAt (a Date) may instead wait on the server until it must start
     **/
    async setTask(task: string, on: boolean, readyAt: Date | string | null = null) {
        if (!this.credentials) {
            this.errorMessage = new ApiError('unauthorized').message;
            this.changed();
            return;
        }
        this.pendingTasks = { ...this.pendingTasks, [task]: on };
        this.changed();
        const info = taskInfo(task);
        const title = info ? info.title : task;
        const reached = () => taskOn(this.tasks, task) === on || (on && task === 'spaPreheat' && scheduledPreheat(this.tasks) !== null);
        try {
            this.tasks = await this.client.setTask(task, on, readyAt, this.credentials.token);
            // the pool may need two presses of the water flow key
            const confirmed = await this.awaitConfirmation(reached, task === 'pool' ? WATER_MODE_TIMEOUT_MS : CONFIRMATION_TIMEOUT_MS);
            if (confirmed === false) {
                this.errorMessage = `The controller hasn’t finished turning ${on ? 'on' : 'off'} ${title} yet.`;
            }
        } catch (error) {
            await this.handleControlError(error, 'Sign in again to control equipment.', 'Your account can’t change equipment.');
        } finally {
            const { [task]: _, ...rest } = this.pendingTasks; // eslint-disable-line no-unused-vars
            this.pendingTasks = rest;
            this.changed();
        }
    }

    /** asks the server for a water flow mode, then polls until the controller reports it */
    async setWaterMode(mode: WaterModeId) {
        if (!this.credentials || mode === this.waterMode) {
            return;
        }
        this.pendingWaterMode = mode;
        this.changed();
        try {
            await this.client.setWaterMode(mode, this.credentials.token);
            const confirmed = await this.awaitConfirmation(() => this.waterMode === mode, WATER_MODE_TIMEOUT_MS);
            if (confirmed === false) {
                this.errorMessage = `The controller hasn’t switched to ${waterModeInfo(mode)?.title || mode} yet.`;
            }
        } catch (error) {
            await this.handleControlError(error, 'Sign in again to change the water flow.', 'Your account can’t change the water flow.');
        } finally {
            this.pendingWaterMode = null;
            this.changed();
        }
    }

    /**
     * true once reached() holds, false at the timeout, null if the server is lost meanwhile.
     * While live, the controller's report arrives as a push; otherwise it's polled for.
     **/
    async awaitConfirmation(reached: () => boolean, timeoutMs: number) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (this.isLive) {
                if (reached()) {
                    this.confirmedChanges += 1;
                    return true;
                }
                // a push missed while the connection changed is caught by refreshing now and then
                const pushed = await this.nextPush(Math.min(this.confirmationPollMs * LIVE_CONFIRMATION_POLLS, deadline - Date.now()));
                if (!pushed) {
                    await this.refresh();
                }
            } else {
                await sleep(this.confirmationPollMs);
                await this.refresh();
            }
            if (reached()) {
                this.confirmedChanges += 1;
                return true;
            }
            if (!this.isConnected) {
                return null;
            }
        }
        return false;
    }

    async handleControlError(error: unknown, signInAgain: string, notAllowed: string) {
        if (error instanceof ApiError && error.kind === 'unauthorized') {
            this.expire();
            this.errorMessage = `Your sign-in is no longer valid. ${signInAgain}`;
        } else if (error instanceof ApiError && error.status === 403) {
            // an admin may have changed this account's role
            await this.refreshAccount();
            this.errorMessage = notAllowed;
        } else {
            this.handle(error);
        }
        this.changed();
    }

    /**
     * saves each changed setpoint for the device, then refreshes so the tiles show the new
     * targets; setpoints is { pool, spa } in °F
     **/
    async setSetpoints(setpoints: Record<string, number>, deviceId: string) {
        const credentials = this.requireCredentials();
        try {
            for (const [body, degrees] of Object.entries(setpoints)) {
                const current = this.heating?.setpoints?.[body] ? this.heating.setpoints[body][deviceId] : undefined;
                if (degrees !== current) {
                    await this.client.setSetpoint(degrees, deviceId, body, credentials.token);
                }
            }
        } catch (error) {
            if (error instanceof ApiError && error.kind === 'unauthorized') {
                this.expire();
                throw new Error('Your sign-in is no longer valid. Sign in again to change setpoints.');
            }
            if (error instanceof ApiError && error.status === 403) {
                await this.refreshAccount();
                throw new Error('Your account can’t change setpoints.');
            }
            throw error;
        }
        await this.refresh();
    }

    // MARK: errors

    markConnected() {
        this.connection = 'connected';
        this.connectionFailure = null;
    }

    handle(error: unknown) {
        if (isAbort(error)) {
            return;
        }
        if (error instanceof ApiError && error.kind === 'unreachable') {
            this.connection = 'disconnected';
            this.connectionFailure = error.message;
        } else {
            // the server answered, so the connection is fine even though the request failed
            this.markConnected();
            this.errorMessage = errorMessageOf(error) || 'Something went wrong.';
        }
        this.changed();
    }
}

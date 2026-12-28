// Administrator view of the server's log: older entries load in batches as the list scrolls.

import { h, confirmAction } from '../dom.js';
import { errorMessageOf } from '../types.js';
import { topbar, barButton, formSection, formRow, spinner, renderer } from '../ui.js';

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const PAGE_SIZE = 50;
const MAX_DISPLAYED = 500;
const FOLLOW_MS = 2000;

type Entry = { id: string; timestamp: string; level: string; message: string };

const isoTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? timestamp : date.toISOString();
};

export const mountServerLogs = (root: any, app: any) => {
    const { store, client } = app;
    let entries: Entry[] = [];
    let next: string | null = null;
    let followCursor: string | null = null;
    let search = '';
    let appliedSearch = '';
    let levels: string[] = [];
    let colored = false;
    let following = false;
    let loading = false;
    let error: string | null = null;
    let denied = false;
    let generation = 0;
    let disposed = false;
    let pollTimer: any = null;
    let searchTimer: any = null;
    let list: any = null;
    let followInFlight = false;
    let olderPending = false;
    let scrollAnchor: { id: string; offset: number } | null = null;

    let rotation: any = null;
    let sizeDraft = '';
    let filesDraft = '';
    let rotationError: string | null = null;
    let rotationMessage: string | null = null;
    let saving = false;

    const token = () => (store.credentials && store.credentials.token) || '';
    let identity = `${Boolean(store.isAdmin)}|${token()}`;
    const allowed = () => !disposed && Boolean(store.isAdmin) && Boolean(store.credentials) && !denied;

    const stopPolling = () => {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
    };

    const schedulePoll = (delay = FOLLOW_MS) => {
        stopPolling();
        if (following && allowed()) {
            pollTimer = setTimeout(() => {
                pollTimer = null;
                void poll();
            }, delay);
        }
    };

    const setFollowing = (on: boolean) => {
        following = on && allowed();
        stopPolling();
        if (following) {
            scrollAnchor = null;
            if (list) {
                list.scrollTop = 0;
            }
            schedulePoll(0);
        }
        redraw();
    };

    const clear = () => {
        generation += 1;
        entries = [];
        next = null;
        followCursor = null;
        loading = false;
        followInFlight = false;
        olderPending = false;
        scrollAnchor = null;
        error = null;
    };

    const handleError = (failure: any): string => {
        if (failure && (failure.status === 401 || failure.status === 403)) {
            denied = true;
            following = false;
            stopPolling();
            clear();
            rotation = null;
            redraw();
            return 'Only an administrator can view server logs.';
        }
        return errorMessageOf(failure) || 'Couldn’t load server logs.';
    };

    const query = (extra: Record<string, any> = {}) => ({
        limit: PAGE_SIZE,
        search: appliedSearch || undefined,
        levels: [...levels],
        ...extra
    });

    const reload = async () => {
        clear();
        stopPolling();
        if (!allowed()) {
            redraw();
            return;
        }
        const started = generation;
        loading = true;
        redraw();
        try {
            const page = await client.fetchServerLogs(token(), query());
            if (started !== generation || !allowed()) {
                return;
            }
            entries = page.entries;
            next = page.next;
            followCursor = page.follow;
            if (list) {
                list.scrollTop = 0;
            }
        } catch (failure) {
            if (started === generation && !disposed) {
                error = handleError(failure);
            }
        } finally {
            if (started === generation && !disposed) {
                loading = false;
                redraw();
                schedulePoll();
            }
        }
    };

    const loadOlder = async () => {
        if (!allowed() || loading || !next) {
            return;
        }
        const started = generation;
        loading = true;
        redraw();
        try {
            const page = await client.fetchServerLogs(token(), query({ before: next }));
            if (started !== generation || !allowed()) {
                return;
            }
            const known = new Set(entries.map((entry) => entry.id));
            entries = [...entries, ...page.entries.filter((entry: Entry) => !known.has(entry.id))];
            next = page.next;
            error = null;
        } catch (failure) {
            if (started === generation && !disposed) {
                error = handleError(failure);
            }
        } finally {
            if (started === generation && !disposed) {
                loading = false;
                redraw();
            }
        }
    };

    const browseOlder = () => {
        if (loading && followInFlight) {
            olderPending = true;
            return;
        }
        void loadOlder();
    };

    const poll = async () => {
        if (!following || !allowed()) {
            return;
        }
        if (loading) {
            schedulePoll();
            return;
        }
        if (followCursor === null) {
            await reload();
            return;
        }
        const started = generation;
        loading = true;
        followInFlight = true;
        let more = false;
        try {
            const page = await client.fetchServerLogs(token(), query({ after: followCursor }));
            if (started !== generation || !allowed() || !following) {
                return;
            }
            if (page.reset) {
                loading = false;
                followInFlight = false;
                await reload();
                return;
            }
            const known = new Set(entries.map((entry) => entry.id));
            const added = page.entries.filter((entry: Entry) => !known.has(entry.id));
            const readingOlder = Boolean(list && list.scrollTop > 40);
            entries = [...added, ...entries];
            if (entries.length > MAX_DISPLAYED && !readingOlder) {
                entries = entries.slice(0, MAX_DISPLAYED);
                next = entries[entries.length - 1].id;
            }
            followCursor = page.follow;
            more = Boolean(page.hasMore);
            error = null;
            if (added.length && list) {
                if (!readingOlder) {
                    scrollAnchor = null;
                    list.scrollTop = 0;
                } else if (!scrollAnchor && typeof list.getBoundingClientRect === 'function') {
                    const top = list.getBoundingClientRect().top;
                    const rows = Array.from(list.querySelectorAll('.server-log-entry')) as any[];
                    const row = rows.find((each) => each.getBoundingClientRect().bottom > top);
                    const id = row?.getAttribute('data-key');
                    if (id) {
                        scrollAnchor = { id, offset: row.getBoundingClientRect().top - top };
                    }
                }
            }
        } catch (failure) {
            if (started === generation && !disposed) {
                error = handleError(failure);
            }
        } finally {
            if (started === generation && !disposed) {
                loading = false;
                followInFlight = false;
                redraw();
                schedulePoll(more ? 100 : FOLLOW_MS);
                if (olderPending) {
                    olderPending = false;
                    void loadOlder();
                }
            }
        }
    };

    const applySearch = () => {
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
        if (search !== appliedSearch) {
            appliedSearch = search;
            void reload();
        }
    };

    const loadRotation = async () => {
        if (!allowed()) {
            return;
        }
        const who = identity;
        try {
            const result = await client.fetchServerLogRotation(token());
            if (!allowed() || who !== identity) {
                return;
            }
            rotation = result;
            sizeDraft = String(result.maxSizeMB);
            filesDraft = String(result.maxFiles);
            rotationError = null;
        } catch (failure) {
            if (!disposed && who === identity) {
                rotationError = handleError(failure);
                redraw();
            }
            return;
        }
        redraw();
    };

    const rotationValid = () => {
        if (!rotation) {
            return false;
        }
        const size = Number(sizeDraft);
        const files = Number(filesDraft);
        return sizeDraft.trim() !== '' && filesDraft.trim() !== '' &&
            Number.isInteger(size) && size >= rotation.minimumSizeMB && size <= rotation.maximumSizeMB &&
            Number.isInteger(files) && files >= rotation.minimumFiles && files <= rotation.maximumFiles;
    };

    const saveRotation = async () => {
        if (!allowed() || saving) {
            return;
        }
        if (!rotationValid()) {
            rotationError = rotation
                ? `Enter a size from ${rotation.minimumSizeMB} to ${rotation.maximumSizeMB} MB and ${rotation.minimumFiles} to ${rotation.maximumFiles} log files.`
                : 'Log rotation settings haven’t loaded.';
            redraw();
            return;
        }
        const changes = { maxSizeMB: Number(sizeDraft), maxFiles: Number(filesDraft) };
        const who = identity;
        if (changes.maxFiles < rotation.maxFiles) {
            const confirmed = await confirmAction({
                title: 'Keep fewer log files?',
                message: 'The server will delete the oldest log files beyond the new limit.',
                action: 'Save',
                destructive: true
            });
            if (!confirmed || !allowed() || who !== identity) {
                return;
            }
        }
        saving = true;
        rotationError = null;
        rotationMessage = null;
        redraw();
        try {
            const result = await client.updateServerLogRotation(changes, token());
            if (!allowed() || who !== identity) {
                return;
            }
            rotation = result;
            sizeDraft = String(result.maxSizeMB);
            filesDraft = String(result.maxFiles);
            rotationMessage = 'Log rotation saved.';
            void reload();
        } catch (failure) {
            if (!disposed && who === identity) {
                rotationError = handleError(failure);
            }
        } finally {
            saving = false;
            if (!disposed) {
                redraw();
            }
        }
    };

    const onScroll = (event: any) => {
        const element = event.target;
        if (!error && next && (!loading || (followInFlight && !olderPending)) &&
            element.scrollTop + element.clientHeight >= element.scrollHeight - 80) {
            browseOlder();
        }
    };

    const toggle = (label: string, checked: boolean, change: (on: boolean) => void) =>
        h('label', { class: 'server-log-toggle' },
            h('input', {
                type: 'checkbox',
                role: 'switch',
                checked,
                'aria-checked': String(checked),
                onChange: (event: any) => change(Boolean(event.target.checked))
            }),
            h('span', null, label));

    const rotationSection = () => formSection({
        header: 'Log Rotation',
        footer: rotation
            ? 'The server starts a new log when the current one reaches this size. The number kept includes the current log; older logs are deleted.'
            : undefined
    },
    rotation
        ? [
            formRow(
                h('label', { for: 'server-log-size', class: 'label' }, 'Maximum Size (MB)'),
                h('input', {
                    id: 'server-log-size', class: 'trailing', type: 'number',
                    min: rotation.minimumSizeMB, max: rotation.maximumSizeMB, step: 1,
                    value: sizeDraft, disabled: saving,
                    onInput: (event: any) => { sizeDraft = event.target.value; rotationMessage = null; redraw(); }
                })),
            formRow(
                h('label', { for: 'server-log-files', class: 'label' }, 'Log Files to Keep'),
                h('input', {
                    id: 'server-log-files', class: 'trailing', type: 'number',
                    min: rotation.minimumFiles, max: rotation.maximumFiles, step: 1,
                    value: filesDraft, disabled: saving,
                    onInput: (event: any) => { filesDraft = event.target.value; rotationMessage = null; redraw(); }
                })),
            formRow(
                h('span', { class: 'secondary', role: 'status' }, rotationMessage || ''),
                h('button', {
                    class: 'button', type: 'button', style: { marginLeft: 'auto' },
                    disabled: saving || !rotationValid(),
                    onClick: saveRotation
                }, saving ? 'Saving…' : 'Save Rotation'))
        ]
        : rotationError ? null : formRow(spinner()),
    rotationError
        ? formRow(
            h('span', { class: 'error-text', role: 'alert' }, rotationError),
            !rotation ? h('button', { class: 'button', type: 'button', onClick: loadRotation }, 'Retry') : null)
        : null);

    const render = () => {
        const bar = topbar({
            title: 'Server Logs',
            back: 'maintenance',
            backTitle: 'Server Maintenance',
            trailing: allowed() ? barButton({ label: 'Refresh', iconName: 'refresh', onClick: () => { void reload(); } }) : null
        });
        if (!allowed()) {
            return [
                bar,
                h('main', { class: 'page' },
                    h('div', { class: 'center-message', role: 'alert' },
                        h('h2', null, 'Administrator Access Required'),
                        'Only an administrator can view server logs.'))
            ];
        }
        return [
            bar,
            h('main', { class: 'page', style: { '--page-width': '1000px' } },
                h('div', { class: 'server-log-controls' },
                    h('form', {
                        class: 'server-log-search',
                        role: 'search',
                        onSubmit: (event: any) => {
                            event.preventDefault();
                            applySearch();
                        }
                    },
                    h('input', {
                        id: 'server-log-search',
                        type: 'search',
                        placeholder: 'Search server logs',
                        'aria-label': 'Search server logs',
                        maxlength: 500,
                        value: search,
                        onInput: (event: any) => {
                            search = event.target.value;
                            if (searchTimer) {
                                clearTimeout(searchTimer);
                            }
                            searchTimer = setTimeout(applySearch, 300);
                        }
                    }),
                    h('button', { class: 'button', type: 'submit' }, 'Search')),
                    h('div', { class: 'chips', role: 'group', 'aria-label': 'Log levels' },
                        h('button', {
                            class: 'chip', type: 'button',
                            'aria-pressed': String(levels.length === 0),
                            onClick: () => {
                                levels = [];
                                void reload();
                            }
                        }, 'All Levels'),
                        LOG_LEVELS.map((level) => h('button', {
                            class: 'chip', type: 'button',
                            'aria-pressed': String(levels.includes(level)),
                            onClick: () => {
                                levels = levels.includes(level)
                                    ? levels.filter((each) => each !== level)
                                    : LOG_LEVELS.filter((each) => each === level || levels.includes(each));
                                void reload();
                            }
                        }, level.toUpperCase()))),
                    h('div', { class: 'server-log-toggles' },
                        toggle('Color Code', colored, (on) => { colored = on; redraw(); }),
                        toggle('Follow', following, setFollowing))),
                h('div', {
                    class: ['server-log-list', colored ? 'colored' : ''],
                    role: 'region',
                    'aria-label': 'Server log entries',
                    tabindex: 0,
                    ref: (element: any) => {
                        list = element;
                        if (scrollAnchor) {
                            const saved = scrollAnchor;
                            scrollAnchor = null;
                            const rows = Array.from(element.querySelectorAll('.server-log-entry')) as any[];
                            const row = rows.find((each) => each.getAttribute('data-key') === saved.id);
                            if (row) {
                                element.scrollTop += row.getBoundingClientRect().top -
                                    element.getBoundingClientRect().top - saved.offset;
                            }
                        }
                    },
                    onScroll
                },
                h('ol', { class: 'server-log-entries' },
                    entries.map((entry) => h('li', {
                        class: `server-log-entry server-log-${entry.level}`,
                        'data-key': entry.id
                    },
                    h('time', { datetime: entry.timestamp }, isoTime(entry.timestamp)),
                    ' ',
                    h('span', { class: 'server-log-level' }, entry.level.toUpperCase()),
                    ' ',
                    h('span', { class: 'server-log-message' }, entry.message.replace(/\r\n|[\n\r\u2028\u2029]/g, ' '))))),
                h('div', { class: 'server-log-end' },
                    error ? h('div', { class: 'error-text', role: 'alert' }, error) : null,
                    loading && !followInFlight ? spinner() : null,
                    !loading && !entries.length && !error
                        ? h('div', null, next ? 'No matching entries in this batch.' : 'No server logs match.')
                        : null,
                    next
                        ? h('button', {
                            class: 'button', type: 'button', disabled: loading,
                            onClick: browseOlder
                        }, 'Load Older Logs')
                        : null,
                    !loading && !next && entries.length
                        ? h('div', { class: 'secondary' }, 'Beginning of retained logs.')
                        : null,
                    error && !next
                        ? h('button', { class: 'button', type: 'button', onClick: () => { void reload(); } }, 'Retry')
                        : null)),
                h('div', { class: 'form server-log-rotation' }, rotationSection()))
        ];
    };

    const redraw = renderer(root, render, () => !disposed);

    const unsubscribe = store.subscribe(() => {
        const current = `${Boolean(store.isAdmin)}|${token()}`;
        if (current === identity) {
            return;
        }
        identity = current;
        clear();
        stopPolling();
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
        following = false;
        followInFlight = false;
        denied = false;
        rotation = null;
        rotationError = null;
        rotationMessage = null;
        search = '';
        appliedSearch = '';
        levels = [];
        if (allowed()) {
            void reload();
            void loadRotation();
        }
        redraw();
    });

    document.title = 'Server Logs';
    redraw();
    if (allowed()) {
        void reload();
        void loadRotation();
    }
    return () => {
        disposed = true;
        clear();
        stopPolling();
        if (searchTimer) {
            clearTimeout(searchTimer);
        }
        unsubscribe();
    };
};

// Administrator view for backing up and restoring the server's database.

import { h, confirmAction } from '../dom.js';
import { errorMessageOf } from '../types.js';
import { topbar, barButton, formSection, formRow, select, spinner, renderer } from '../ui.js';

type Backup = { id: string; createdAt: string; kind: 'manual' | 'scheduled'; sizeBytes: number };

export const backupSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const mountDatabaseBackups = (root: any, app: any) => {
    const { store, client } = app;
    let state: any = null;
    let source: 'server' | 'file' = 'server';
    let selected = '';
    let file: File | null = null;
    let scheduled = true;
    let time = '04:00';
    let keep = '14';
    let loading = false;
    let working: string | null = null;
    let error: string | null = null;
    let message: string | null = null;
    let denied = false;
    let restoredSignIn = false;
    let disposed = false;
    let generation = 0;

    const token = () => (store.credentials && store.credentials.token) || '';
    let identity = `${Boolean(store.isAdmin)}|${token()}`;
    const allowed = () => !disposed && Boolean(store.isAdmin) && Boolean(store.credentials) && !denied;

    const date = (value: string) => {
        try {
            return new Date(value).toLocaleString(undefined, {
                timeZone: state?.settings?.timeZone,
                year: 'numeric', month: 'short', day: 'numeric',
                hour: 'numeric', minute: '2-digit', second: '2-digit'
            });
        } catch {
            return new Date(value).toLocaleString();
        }
    };

    const apply = (result: any, resetDrafts = true) => {
        state = result;
        if (resetDrafts) {
            scheduled = result.settings.scheduled;
            time = result.settings.time;
            keep = String(result.settings.keep);
        }
        if (!result.backups.some((backup: Backup) => backup.id === selected)) {
            selected = result.backups.length ? result.backups[0].id : '';
        }
    };

    const handleError = (failure: any) => {
        if (failure && (failure.status === 401 || failure.status === 403)) {
            denied = true;
            state = null;
            file = null;
            selected = '';
            error = null;
            return;
        }
        error = errorMessageOf(failure) || 'Couldn’t complete the database maintenance operation.';
    };

    const load = async () => {
        if (!allowed() || working) return;
        const started = ++generation;
        loading = true;
        error = null;
        redraw();
        try {
            const result = await client.fetchDatabaseBackups(token());
            if (started === generation && allowed()) apply(result);
        } catch (failure) {
            if (started === generation && !disposed) handleError(failure);
        } finally {
            if (started === generation && !disposed) {
                loading = false;
                redraw();
            }
        }
    };

    const run = async (name: string, action: (auth: string) => Promise<string | null>) => {
        if (!allowed() || working) return;
        const who = identity;
        ++generation;
        loading = false;
        working = name;
        error = null;
        message = null;
        redraw();
        try {
            const result = await action(token());
            if (!disposed && who === identity) message = result;
        } catch (failure) {
            if (!disposed && who === identity) handleError(failure);
        } finally {
            if (!disposed && (who === identity || restoredSignIn)) {
                working = null;
                redraw();
            }
        }
    };

    const backupNow = () => run('backup', async (auth) => {
        const result = await client.createDatabaseBackup(auth);
        const current = await client.fetchDatabaseBackups(auth);
        if (allowed() && auth === token()) {
            apply(current, false);
            selected = result.backup.id;
        }
        return result.removed?.length
            ? `Backup created. Removed ${result.removed.length} old backup${result.removed.length === 1 ? '' : 's'}.`
            : 'Backup created.';
    });

    const restore = async () => {
        if (!allowed() || working) return;
        const chosenSource = source;
        const chosenFile = file;
        const chosenBackup: Backup | undefined = state?.backups.find((backup: Backup) => backup.id === selected);
        if (chosenSource === 'server' ? !chosenBackup : !chosenFile) return;
        const label = chosenSource === 'file' ? chosenFile!.name : date(chosenBackup!.createdAt);
        const who = identity;
        const confirmed = await confirmAction({
            title: 'Restore the database?',
            message: `This replaces all current history, settings and accounts with the backup from ${label}. You may need to sign in again.`,
            action: 'Restore Now',
            destructive: true
        });
        if (!confirmed || !allowed() || who !== identity) return;
        await run('restore', async (auth) => {
            const result = chosenSource === 'file'
                ? await client.restoreUploadedDatabaseBackup(chosenFile, auth)
                : await client.restoreDatabaseBackup(chosenBackup!.id, auth);
            if (result.signInRequired) {
                restoredSignIn = true;
                state = null;
                file = null;
                store.expire();
                return null;
            }
            const current = await client.fetchDatabaseBackups(auth);
            if (allowed() && auth === token()) {
                apply(current);
                file = null;
            }
            void store.refresh?.();
            return 'Database restored.';
        });
    };

    const download = (backup: Backup) => run('download', async (auth) => {
        const blob = await client.downloadDatabaseBackup(backup.id, auth);
        if (!allowed() || auth !== token()) return null;
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = backup.id;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return 'Backup downloaded.';
    });

    const valid = () => {
        if (!state) return false;
        const count = Number(keep);
        return /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && keep.trim() !== '' && Number.isInteger(count)
            && count >= state.settings.minimumKeep && count <= state.settings.maximumKeep;
    };

    const save = async () => {
        if (!allowed() || working) return;
        if (!valid()) {
            error = state
                ? `Enter a daily time and a whole number of backups from ${state.settings.minimumKeep} to ${state.settings.maximumKeep}.`
                : 'Backup settings haven’t loaded.';
            redraw();
            return;
        }
        const changes = { scheduled, time, keep: Number(keep) };
        const who = identity;
        if (changes.keep < state.backups.length) {
            const removed = state.backups.length - changes.keep;
            const confirmed = await confirmAction({
                title: 'Keep fewer backups?',
                message: `The server will delete the ${removed} oldest backup${removed === 1 ? '' : 's'}.`,
                action: 'Save',
                destructive: true
            });
            if (!confirmed || !allowed() || who !== identity) return;
        }
        await run('settings', async (auth) => {
            const result = await client.updateDatabaseBackupSettings(changes, auth);
            if (allowed() && auth === token()) apply(result);
            return 'Backup settings saved.';
        });
    };

    const render = () => {
        const bar = topbar({
            title: 'Database Backups',
            back: 'maintenance',
            backTitle: 'Server Maintenance',
            trailing: allowed() ? barButton({ label: 'Refresh', iconName: 'refresh', onClick: () => { void load(); } }) : null
        });
        bar.setAttribute('class', 'topbar database-backups-bar');
        if (restoredSignIn) {
            return [
                bar,
                h('main', { class: 'page' },
                    h('div', { class: 'center-message', role: 'status' },
                        h('h2', null, 'Database Restored'),
                        h('p', null, 'Sign in with an account from the restored backup.'),
                        h('a', { href: '#/' }, 'Sign In')))
            ];
        }
        if (!allowed()) {
            return [
                bar,
                h('main', { class: 'page' },
                    h('div', { class: 'center-message', role: 'alert' },
                        h('h2', null, 'Administrator Access Required'),
                        'Only an administrator can manage database backups.'))
            ];
        }
        const disabled = Boolean(working) || loading;
        const backups: Backup[] = state?.backups || [];
        const progress: Record<string, string> = {
            backup: 'Creating backup…',
            restore: 'Restoring database…',
            download: 'Downloading backup…',
            settings: 'Saving settings…'
        };
        return [
            bar,
            h('main', { class: 'page' },
                h('div', { class: 'form database-backups' },
                    working || message || error
                        ? formSection({},
                            working ? formRow(spinner('small'), h('span', { role: 'status' }, progress[working])) : null,
                            message ? formRow(h('span', { role: 'status' }, message)) : null,
                            error ? formRow(
                                h('span', { class: 'error-text', role: 'alert' }, error),
                                !state ? h('button', { class: 'button', type: 'button', onClick: load }, 'Retry') : null) : null)
                        : null,
                    !state && loading ? formSection({}, formRow(spinner())) : null,
                    state ? [
                        formSection({ header: 'Backup', footer: 'Backs up all history, settings and accounts on the server.' },
                            formRow(h('button', {
                                class: 'button', type: 'button', disabled, onClick: backupNow
                            }, 'Backup Now')),
                            state.lastError ? formRow(h('span', { class: 'error-text' }, state.lastError)) : null),

                        formSection({
                            header: 'Restore',
                            footer: 'Restoring replaces the current database. Downloaded backups contain account information; store them securely.'
                        },
                        formRow(h('span', { class: 'label' }, 'Restore From'),
                            select({
                                label: 'Restore from',
                                value: source,
                                disabled,
                                options: [
                                    { value: 'server', label: 'Backup on the server' },
                                    { value: 'file', label: 'File on this device' }
                                ],
                                onChange: (value: string) => {
                                    source = value === 'file' ? 'file' : 'server';
                                    redraw();
                                }
                            })),
                        source === 'server'
                            ? formRow(h('label', { for: 'database-restore-backup', class: 'label' }, 'Backup'),
                                h('select', {
                                    id: 'database-restore-backup',
                                    value: selected,
                                    disabled: disabled || backups.length === 0,
                                    onChange: (event: any) => { selected = event.target.value; redraw(); }
                                }, backups.length
                                    ? backups.map((backup) => h('option', { value: backup.id },
                                        `${date(backup.createdAt)} · ${backup.kind === 'scheduled' ? 'Scheduled' : 'Manual'}`))
                                    : h('option', { value: '' }, 'No backups')))
                            : formRow(h('label', { for: 'database-restore-file', class: 'label' }, 'Backup File'),
                                h('input', {
                                    id: 'database-restore-file',
                                    type: 'file',
                                    ref: (element: HTMLInputElement) => {
                                        if (!file && element.value) element.value = '';
                                    },
                                    accept: '.gz,.ndjson,application/gzip,application/octet-stream',
                                    disabled,
                                    onChange: (event: any) => {
                                        file = event.target.files && event.target.files[0] ? event.target.files[0] : null;
                                        redraw();
                                    }
                                })),
                        formRow(h('button', {
                            class: 'button destructive', type: 'button',
                            disabled: disabled || (source === 'server' ? !selected : !file),
                            onClick: restore
                        }, 'Restore Now'))),

                        formSection({
                            header: 'Schedule and Retention',
                            footer: `Daily backups use the server’s time zone (${state.settings.timeZone}). The oldest backups are deleted when the number kept is exceeded.`
                        },
                        formRow(h('label', { class: 'server-log-toggle', for: 'database-backup-scheduled' },
                            h('input', {
                                id: 'database-backup-scheduled', type: 'checkbox', role: 'switch',
                                checked: scheduled, 'aria-checked': String(scheduled), disabled,
                                onChange: (event: any) => { scheduled = Boolean(event.target.checked); redraw(); }
                            }),
                            h('span', null, 'Back Up Daily'))),
                        formRow(h('label', { for: 'database-backup-time', class: 'label' }, 'Daily Time'),
                            h('input', {
                                id: 'database-backup-time', class: 'trailing', type: 'time',
                                value: time, disabled: disabled || !scheduled,
                                onInput: (event: any) => { time = event.target.value; redraw(); }
                            })),
                        formRow(h('label', { for: 'database-backup-keep', class: 'label' }, 'Backups to Keep'),
                            h('input', {
                                id: 'database-backup-keep', class: 'trailing', type: 'number',
                                min: state.settings.minimumKeep, max: state.settings.maximumKeep, step: 1,
                                value: keep, disabled,
                                onInput: (event: any) => { keep = event.target.value; redraw(); }
                            })),
                        formRow(h('span', { class: 'label' }, 'Next Backup'),
                            h('span', { class: 'value' }, state.nextRunAt ? date(state.nextRunAt) : 'Off')),
                        formRow(h('button', {
                            class: 'button', type: 'button', style: { marginLeft: 'auto' },
                            disabled: disabled || !valid(), onClick: save
                        }, 'Save Backup Settings'))),

                        formSection({ header: `Saved Backups (${backups.length})` },
                            backups.length
                                ? backups.map((backup) => formRow(
                                    h('div', { class: 'row-text' },
                                        h('span', null, date(backup.createdAt)),
                                        h('small', null, `${backup.kind === 'scheduled' ? 'Scheduled' : 'Manual'} · ${backupSize(backup.sizeBytes)}`)),
                                    h('button', {
                                        class: 'button small', type: 'button', style: { marginLeft: 'auto' },
                                        disabled,
                                        'aria-label': `Download backup from ${date(backup.createdAt)}`,
                                        onClick: () => download(backup)
                                    }, 'Download')))
                                : formRow(h('span', { class: 'secondary' }, 'No backups yet.')))
                    ] : null))
        ];
    };

    const redraw = renderer(root, render, () => !disposed);

    const unsubscribe = store.subscribe(() => {
        const current = `${Boolean(store.isAdmin)}|${token()}`;
        if (current === identity) return;
        identity = current;
        ++generation;
        state = null;
        file = null;
        selected = '';
        source = 'server';
        loading = false;
        working = null;
        error = null;
        message = null;
        denied = false;
        if (store.credentials) restoredSignIn = false;
        if (allowed()) void load();
        redraw();
    });

    document.title = 'Database Backups';
    redraw();
    if (allowed()) void load();
    return () => {
        disposed = true;
        ++generation;
        unsubscribe();
    };
};

import { errorMessageOf } from '../types.js';
// Settings: the pool's name and the account signed in. Signing in is the sign-in page's; Settings
// shows only once someone has. The event log and server maintenance open from the main page.

import { h, confirmAction } from '../dom.js';
import { DEFAULT_POOL_NAME, roleInfo, passwordProblem, passwordAcceptable, aboutLine } from '../model.js';
import { RECONNECT_CHOICES, DEFAULT_RECONNECT_SECONDS } from '../store.js';
import { formatDurationSeconds } from '../format.js';
import * as prefs from '../prefs.js';
import { topbar, barButton, navigate, formSection, formRow, linkRow, actionRow, passwordInput, revealer, select, spinner, renderer } from '../ui.js';

export const mountSettings = (root: any, app: any) => {
    const { store, client } = app;
    let poolName = prefs.read('poolName', DEFAULT_POOL_NAME);
    // the sign-in services the server offers; null until it says
    let choices: any = null;
    let methodsError: any = null;
    let linking: any = null;
    // the pool server's build, for the about line; null until it answers
    let serverInfo: any = null;

    const token = () => store.credentials ? store.credentials.token : '';

    const loadChoices = async () => {
        try {
            choices = await client.fetchSignInChoices();
        } catch {
            choices = null;
        }
        redraw();
    };

    const loadServerInfo = async () => {
        try {
            serverInfo = await client.fetchSystemInfo(token());
            redraw();
        } catch {
            // the about line shows a dash for the server
        }
    };

    const link = async (provider: any) => {
        linking = provider.id;
        methodsError = null;
        redraw();
        try {
            const { url } = await client.linkIdentity(provider.id, token());
            location.assign(url);
        } catch (error) {
            methodsError = errorMessageOf(error);
            linking = null;
            redraw();
        }
    };

    const unlink = async (provider: any) => {
        const confirmed = await confirmAction({
            title: `Stop signing in with ${provider.displayName}?`,
            message: 'You can link it again later.',
            action: 'Unlink',
            destructive: true
        });
        if (!confirmed) {
            return;
        }
        try {
            await client.unlinkIdentity(provider.id, token());
            methodsError = null;
            await store.refreshAccount();
        } catch (error) {
            methodsError = errorMessageOf(error);
        }
        redraw();
    };

    const setPoolName = (value: any) => {
        poolName = value;
        prefs.write('poolName', value.trim() || DEFAULT_POOL_NAME);
        app.settingsChanged();
    };

    const setReconnect = (value: any) => {
        prefs.write('reconnectSeconds', Number(value));
        // the new interval applies to the wait already under way
        store.startPolling();
        redraw();
    };

    const poolSection = () => formSection({
        header: 'Pool',
        footer: 'This page reaches the pool server through the web service it came from. The server it talks to is set where the web service is installed.'
    },
    formRow(h('label', { for: 'pool-name' }, 'Name'),
        h('input', {
            id: 'pool-name',
            class: 'trailing',
            value: poolName,
            placeholder: DEFAULT_POOL_NAME,
            autocomplete: 'off',
            onInput: (event: any) => setPoolName(event.target.value),
            onBlur: () => {
                if (!poolName.trim()) {
                    poolName = DEFAULT_POOL_NAME;
                    redraw();
                }
            }
        })),
    formRow(h('span', { class: 'label' }, 'Server'), h('span', { class: 'value' }, app.apiServer || '—')),
    formRow(h('label', { class: 'label' }, 'Retry Every'),
        select({
            label: 'Retry Every',
            value: String(prefs.read('reconnectSeconds', DEFAULT_RECONNECT_SECONDS)),
            options: RECONNECT_CHOICES.map((seconds) => ({ value: String(seconds), label: formatDurationSeconds(seconds) })),
            onChange: setReconnect
        })));

    const providers = () => choices ? choices.providers : [];

    const methodsSection = () => {
        const methods = (store.credentials && store.credentials.methods) || [];
        if (providers().length === 0) {
            return null;
        }
        return formSection({
            header: 'Sign-In Methods',
            footer: methodsError || 'Link a service to sign in with it instead of a password.',
            footerClass: methodsError ? 'error' : ''
        },
        ...providers().map((provider: any) => methods.includes(provider.id)
            ? formRow(h('span', { class: 'label' }, provider.displayName),
                h('span', { class: 'value' }, 'Linked'),
                h('button', { class: 'button small', type: 'button', onClick: () => unlink(provider) }, 'Unlink'))
            : actionRow(`Link ${provider.displayName}`, () => link(provider), { busy: linking === provider.id })));
    };

    const accountSection = () => {
        const credentials = store.credentials;
        if (!credentials) {
            return null;
        }
        const role = roleInfo(credentials.role);
        return [formSection({ header: 'Account', footer: 'You stay signed in on this browser until you sign out.' },
            formRow(h('span', { class: 'label' }, 'Signed In'), h('span', { class: 'value' }, role ? `${credentials.email} · ${role.title}` : credentials.email)),
            store.hasPassword ? linkRow('Change Password', '#/settings/password') : null,
            // the page goes back to the sign-in page
            actionRow('Sign Out', () => store.signOut({ endSession: true }), { destructive: true })),
        methodsSection()];
    };

    const render = () => [
        topbar({
            title: 'Settings',
            back: '',
            backTitle: app.poolName(),
            trailing: barButton({ label: 'Done', strong: true, onClick: () => navigate('') })
        }),
        h('main', { class: 'page' },
            h('div', { class: 'form' }, poolSection(), accountSection(),
                h('div', { class: 'form-footer' }, aboutLine(app.webCommit, serverInfo))))
    ];

    const redraw = renderer(root, render);
    const unsubscribe = store.subscribe(redraw);
    const unwatch = app.onSettingsChanged(redraw);
    document.title = 'Settings';
    redraw();
    loadChoices();
    loadServerInfo();
    return () => {
        unsubscribe();
        unwatch();
    };
};

/** any signed-in account changing its own password */
export const mountChangePassword = (root: any, app: any) => {
    const { store } = app;
    let current = '';
    let password = '';
    let confirmation = '';
    let saving = false;
    let errorMessage: any = null;
    const reveal = revealer(() => redraw());

    const canSave = () => current && passwordAcceptable(password, confirmation) && !saving;

    const save = async () => {
        if (!canSave()) {
            return;
        }
        saving = true;
        errorMessage = null;
        redraw();
        try {
            await store.changePassword(current, password);
            navigate('settings');
        } catch (error) {
            errorMessage = errorMessageOf(error);
        } finally {
            saving = false;
            redraw();
        }
    };

    const render = () => {
        const problem = errorMessage || passwordProblem(password, confirmation);
        const field = (label: any, value: any, set: any, autocomplete: any) => formRow(passwordInput({
            reveal,
            label,
            value,
            autocomplete,
            onInput: (v) => { set(v); redraw(); },
            onEnter: save
        }));
        return [
            topbar({
                title: 'Change Password',
                back: 'settings',
                backTitle: 'Settings',
                trailing: saving ? spinner() : barButton({ label: 'Save', strong: true, disabled: !canSave(), onClick: save })
            }),
            h('main', { class: 'page' },
                store.credentials
                    ? h('form', { class: 'form', onSubmit: (event: any) => { event.preventDefault(); save(); } },
                        h('input', { type: 'text', name: 'username', autocomplete: 'username', value: store.credentials.email, hidden: true, readonly: true }),
                        formSection({}, field('Current Password', current, (v: any) => { current = v; }, 'current-password')),
                        formSection({
                            footer: problem || 'Other devices signed in to this account will need to sign in again.',
                            footerClass: problem ? 'error' : ''
                        },
                        field('New Password', password, (v: any) => { password = v; }, 'new-password'),
                        field('Confirm Password', confirmation, (v: any) => { confirmation = v; }, 'new-password')))
                    : h('div', { class: 'center-message' }, 'Sign in to change your password.', h('a', { href: '#/settings' }, 'Go to Settings')))
        ];
    };

    const redraw = renderer(root, render);
    const unsubscribe = store.subscribe(redraw);
    document.title = 'Change Password';
    redraw();
    return unsubscribe;
};

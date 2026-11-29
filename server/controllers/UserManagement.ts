'use strict';

import type { Response } from 'express';
import type { AuthedRequest } from '../types/domain';
import { swaggerValue } from '../types/domain';

import * as utils from '../utils/writer';
import { ApiError } from '../utils/writer';
import * as UserManagement from '../service/UserManagementService';
import { assertLoginAllowed, clientAddress, recordLoginFailure, recordLoginSuccess } from '../utils/loginThrottle';

var respond = (res: any, promise: any) => promise
    .then(function (response: unknown) {
        utils.writeJson(res, response);
    })
    .catch(function (response: unknown) {
        utils.writeJson(res, response);
    });

var refuseThrottled = (res: Response, err: { status: number; message: string; headers?: Record<string, string> }) => {
    for (const [name, value] of Object.entries(err.headers || {})) {
        res.setHeader(name, value);
    }
    utils.writeJson(res, { code: err.status, message: err.message }, err.status);
};

/** password / guest sign-in with per-IP and per-account failure limits */
var guardedSignIn = (req: AuthedRequest, res: Response, account: string | undefined, run: () => Promise<unknown>) => {
    const ip = clientAddress(req);
    try {
        assertLoginAllowed(ip, account);
    } catch (err: any) {
        refuseThrottled(res, err);
        return;
    }
    respond(res, run().then((result) => {
        recordLoginSuccess(ip, account);
        return result;
    }, (err) => {
        if (err instanceof ApiError && err.code === 401) {
            recordLoginFailure(ip, account);
        }
        throw err;
    }));
};

export function createUser(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.createUser(req.user, swaggerValue(req, 'account')));
};

export function listUsers(req: AuthedRequest, res: Response) {
    const archived = swaggerValue<string | undefined>(req, 'archived');
    respond(res, UserManagement.listUsers(archived));
};

export function createGuest(req: AuthedRequest, res: Response) {
    const options = swaggerValue<Record<string, unknown>>(req, 'options') || {};
    respond(res, UserManagement.createGuest(req.user, options));
};

export function deleteArchivedUsers(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.deleteArchivedUsers(req.user));
};

export function loginGuest(req: AuthedRequest, res: Response) {
    const credentials = swaggerValue<{ email?: string }>(req, 'credentials') || {};
    guardedSignIn(req, res, credentials.email, () => UserManagement.loginGuest(credentials));
};

export function updateUser(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.updateUser(req.user, swaggerValue<string>(req, 'name'), swaggerValue<Record<string, unknown>>(req, 'changes')));
};

export function deleteUser(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.deleteUser(req.user, swaggerValue<string>(req, 'name')));
};

export function getUser(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.getUser(req.user));
};

export function loginUser(req: AuthedRequest, res: Response) {
    const credentials = swaggerValue<{ email?: string }>(req, 'credentials') || {};
    const header = req.headers['x-pool-bootstrap'];
    const bootstrap = Array.isArray(header) ? header[0] : header;
    guardedSignIn(req, res, credentials.email, () => UserManagement.loginUser(credentials, bootstrap));
};

export function changeCredentials(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.changeCredentials(req.user, swaggerValue(req, 'credentials')));
};

export function logoutUser(req: AuthedRequest, res: Response) {
    respond(res, UserManagement.logoutUser(req.user, req.token));
};

'use strict';

import type { NextFunction, Response } from 'express';
import type { AuthedRequest } from '../types/domain';
import * as utils from '../utils/writer';
import * as ServerLogs from '../service/ServerLogService';

function send(res: Response, next: NextFunction, action: () => Promise<unknown>) {
    Promise.resolve()
        .then(action)
        .then((response) => {
            res.setHeader('Cache-Control', 'no-store');
            utils.writeJson(res, response);
        })
        .catch(next);
}

export function getServerLogs(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => ServerLogs.getLogs({
        limit: req.query.limit,
        before: req.query.before,
        after: req.query.after,
        search: req.query.search,
        levels: req.query.levels
    }, req.user));
}

export function getServerLogRotation(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => ServerLogs.getRotation(req.user));
}

export function setServerLogRotation(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => ServerLogs.updateRotation(req.body, req.user));
}

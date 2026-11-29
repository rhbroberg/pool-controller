'use strict';

import type { Response } from 'express';
import type { AuthedRequest } from '../types/domain';
import { swaggerValue } from '../types/domain';

import * as utils from '../utils/writer';
import * as History from '../service/HistoryService';
import { withHistorySlot } from '../utils/historyGate';

var respond = (res: Response, promise: Promise<unknown>) => promise
    .then((response) => utils.writeJson(res, response))
    .catch((err: any) => {
        if (err && typeof err.status === 'number' && err.message && !(err instanceof utils.ApiError)) {
            for (const [name, value] of Object.entries(err.headers || {})) {
                res.setHeader(name, value as string);
            }
            utils.writeJson(res, { code: err.status, message: err.message }, err.status);
            return;
        }
        utils.writeJson(res, err);
    });

export function getHistory(req: AuthedRequest, res: Response) {
    var names = swaggerValue<string | string[]>(req, 'names');
    var from = swaggerValue<string>(req, 'from');
    var to = swaggerValue<string>(req, 'to');
    var maxPoints = swaggerValue<number | undefined>(req, 'maxPoints');
    var resolution = swaggerValue<number | undefined>(req, 'resolution');
    respond(res, withHistorySlot(() => History.getHistory(names, from, to, maxPoints, resolution)));
};

export function getHistoryAvailability(req: AuthedRequest, res: Response) {
    respond(res, withHistorySlot(() =>
        History.getAvailability(swaggerValue<string>(req, 'from'), swaggerValue<string>(req, 'to'), swaggerValue<string | string[]>(req, 'names'))));
};

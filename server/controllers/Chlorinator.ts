'use strict';

import type { Response } from 'express';
import type { AuthedRequest } from '../types/domain';
import { swaggerValue } from '../types/domain';
import * as utils from '../utils/writer';
import * as Chlorinator from '../service/ChlorinatorService';

export function getChlorinator(_req: AuthedRequest, res: Response) {
    utils.writeJson(res, Chlorinator.getChlorinator());
}

export function setChlorinator(req: AuthedRequest, res: Response) {
    Chlorinator.setChlorinator(swaggerValue<number>(req, 'percent'), req.user)
        .then((response) => utils.writeJson(res, response))
        .catch((error: unknown) => {
            if (error instanceof utils.ApiError) {
                utils.writeJson(res, error.body, error.code);
            } else if (error instanceof Error) {
                utils.writeJson(res, { code: 500, message: error.message }, 500);
            } else {
                utils.writeJson(res, error);
            }
        });
}

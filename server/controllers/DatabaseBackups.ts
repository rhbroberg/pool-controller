'use strict';

import type { NextFunction, Response } from 'express';
import type { AuthedRequest } from '../types/domain';
import * as utils from '../utils/writer';
import * as Backups from '../service/DatabaseBackupService';

function send(res: Response, next: NextFunction, action: () => Promise<unknown>) {
    Promise.resolve()
        .then(action)
        .then((response) => {
            res.setHeader('Cache-Control', 'no-store');
            utils.writeJson(res, response);
        })
        .catch(next);
}

export function getDatabaseBackups(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => Backups.getStatus(req.user));
}

export function createDatabaseBackup(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => Backups.backupNow(req.user));
}

export function setDatabaseBackupSettings(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => Backups.updateSettings(req.body, req.user));
}

export function restoreDatabaseBackup(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, () => Backups.restoreBackup(req.body?.id, req.user, req.token));
}

export function restoreUploadedDatabaseBackup(req: AuthedRequest, res: Response, next: NextFunction) {
    send(res, next, async () => {
        Backups.requireAdmin(req.user);
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type !== 'application/octet-stream') {
            throw new utils.ApiError(415, 'send the backup file as application/octet-stream');
        }
        return Backups.restoreUpload(req, req.user, req.token);
    });
}

export function downloadDatabaseBackup(req: AuthedRequest, res: Response, next: NextFunction) {
    const id = req.swagger.params.id?.value;
    Backups.openBackup(id, req.user)
        .then((backup) => {
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': backup.sizeBytes,
                'Content-Disposition': `attachment; filename="${backup.id}"`,
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff'
            });
            backup.stream.on('error', (error: Error) => res.destroy(error));
            res.on('close', () => backup.stream.destroy());
            backup.stream.pipe(res);
        })
        .catch(next);
}

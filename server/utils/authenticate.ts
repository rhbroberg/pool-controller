import type { AuthedRequest, AuthUser, OAuthScope } from '../types/domain';

import log4js from 'log4js';

import { User as UserModel } from '../models/user';
const User: any = UserModel;
const logger = log4js.getLogger();

// the only requests an uncommissioned admin account, or a guest that hasn't set its password,
// may make
const allowedBeforeCommissioning = ['changeCredentials', 'logoutUser', 'getUser'];

type TokenLookup = {
    token?: string;
    /** OpenAPI operationId; omit for sockets and other non-REST callers */
    operation?: string;
    scopes?: OAuthScope[] | string[];
};

/**
 * resolves a signed-in account from an x-auth token, enforcing role scopes and the
 * commissioning gate. Used by OpenAPI security and by the live socket handshake.
 **/
const userFromToken = async ({ token, operation, scopes = ['account'] }: TokenLookup): Promise<{ user: AuthUser; token: string }> => {
    const user = await User.findByToken(token).catch(() => undefined);
    if (!user || !token) {
        throw { status: 401, message: 'sign in to do that' };
    }
    if (!user.isActive()) {
        if (!user.archivedAt) {
            await User.archiveExpired();
            logger.info(`archived ${user.email}, which expired ${user.expiresAt.toISOString()}`);
        }
        throw { status: 401, message: 'this account has expired' };
    }
    if (user.mustChangeCredentials && !allowedBeforeCommissioning.includes(operation as string)) {
        logger.warn(`REST ${user.email}: refused ${operation || 'live'}; the account must set a new password first`);
        throw { status: 403, message: user.guest ? 'set a password first' : 'change the admin account name and password first' };
    }
    const missing = (scopes || []).filter((scope) => !user.hasScope(scope));
    if (missing.length > 0) {
        logger.warn(`REST ${user.email}: refused ${operation || 'live'}; the ${user.role} role lacks ${missing.join(', ')}`);
        throw { status: 403, message: `the ${user.role} role cannot do that` };
    }
    return { user: user as AuthUser, token };
};

// the OpenAPI validator passes the OAuth2 scopes the operation lists; the signed-in account's role
// must grant every one of them
const authenticate = async (req: AuthedRequest, scopes: OAuthScope[] | string[]): Promise<true> => {
    logger.debug('authenticate sees', scopes);
    const header = req.headers['x-auth'];
    const tokenValue = Array.isArray(header) ? header[0] : header;
    const operation = req.openapi && req.openapi.schema ? req.openapi.schema.operationId : undefined;

    const { user, token } = await userFromToken({ token: tokenValue, operation, scopes });
    req.user = user;
    req.token = token;
    return true;
};

/**
 * live updates need a signed-in account (viewer or above) that has finished commissioning
 **/
const authenticateLiveToken = async (token: string | undefined): Promise<AuthUser> => {
    const { user } = await userFromToken({ token, scopes: ['account'] });
    return user;
};

export { authenticate, authenticateLiveToken, userFromToken };

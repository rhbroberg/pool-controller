import { timingSafeEqual } from 'node:crypto';
import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';

const TEN_YEARS_SEC = 10 * 365 * 24 * 60 * 60;

export function tokensEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    if (a.length !== b.length) {
        return false;
    }
    return timingSafeEqual(a, b);
}

/** static bearer token verifier for a locally issued MCP secret */
export function staticTokenVerifier(expected: string): OAuthTokenVerifier {
    return {
        async verifyAccessToken(token: string): Promise<AuthInfo> {
            if (!tokensEqual(token, expected)) {
                throw new OAuthError(OAuthErrorCode.InvalidToken, 'invalid MCP token');
            }
            return {
                token,
                clientId: 'pool-mcp',
                scopes: ['mcp'],
                expiresAt: Math.floor(Date.now() / 1000) + TEN_YEARS_SEC
            };
        }
    };
}

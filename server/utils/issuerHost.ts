/**
 * Hosts an OpenID issuer must not use, so an admin cannot be tricked into making the pool
 * server fetch discovery from link-local or RFC1918 addresses (SSRF). Tests that run a fake
 * issuer on localhost set OIDC_ALLOW_INSECURE=1, which skips this check.
 **/
export var isPrivateOrLocalHost = (hostname: string) => {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '0.0.0.0') {
        return true;
    }
    if (host === 'metadata.google.internal' || host.endsWith('.internal')) {
        return true;
    }
    const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        if (a === 10 || a === 127 || a === 0) {
            return true;
        }
        if (a === 169 && b === 254) {
            return true;
        }
        if (a === 172 && b >= 16 && b <= 31) {
            return true;
        }
        if (a === 192 && b === 168) {
            return true;
        }
        if (a === 100 && b >= 64 && b <= 127) {
            return true; // carrier-grade NAT
        }
    }
    // IPv6 unique-local and link-local
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
        return true;
    }
    return false;
};

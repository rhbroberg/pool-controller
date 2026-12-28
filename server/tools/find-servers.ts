'use strict';
// Finds pool controller servers on this machine and the local network by asking
// localhost and every address in each attached IPv4 subnet for GET /auth/providers
// (public; /system/info needs a signed-in account).
//
//   node tools/find-servers.js                          scan the local subnets on port 3000
//   node tools/find-servers.js --port 8080              scan another port
//   node tools/find-servers.js --subnet 10.0.1.0/24     scan just a given subnet instead
//   node tools/find-servers.js --timeout 3000           wait longer for slow hosts (milliseconds)
//
// Exits 0 when it finds at least one server and 1 when it finds none.
const os: typeof import('os') = require('os');

const API_BASE = '/rhbroberg/pool-api/1.0.0';
// larger subnets would take minutes; those scan just the /24 around this machine
const MAX_HOSTS = 1024;

var argValue = (flag: string, fallback?: string | number) => {
    const index = process.argv.indexOf(flag);
    return index === -1 ? fallback : process.argv[index + 1];
};

const port = Number(argValue('--port', 3000));
const timeoutMs = Number(argValue('--timeout', 1500));
const concurrency = Number(argValue('--concurrency', 128));

var toInt = (address: any) => address.split('.').reduce((n: any, octet: any) => ((n << 8) | Number(octet)) >>> 0, 0);
var toAddress = (n: any) => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join('.');
var maskOf = (prefix: any) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
var prefixOf = (netmask: any) => toInt(netmask).toString(2).replace(/0/g, '').length;

var subnet = (address: any, prefix: any, name: any) => {
    if (prefix < 32 && 2 ** (32 - prefix) - 2 > MAX_HOSTS) {
        console.log(`${name}: ${toAddress(toInt(address) & maskOf(prefix))}/${prefix} is too large; scanning the /24 around ${address}`);
        prefix = 24;
    }
    const network = (toInt(address) & maskOf(prefix)) >>> 0;
    return { name, network, prefix, cidr: `${toAddress(network)}/${prefix}` };
};

var hostsIn = ({ network, prefix }: any) => {
    if (prefix >= 31) {
        return [network, (network | ~maskOf(prefix)) >>> 0].map(toAddress);
    }
    const hosts = [];
    const broadcast = (network | ~maskOf(prefix)) >>> 0;
    for (let n = network + 1; n < broadcast; n++) {
        hosts.push(toAddress(n));
    }
    return hosts;
};

var localSubnets = () => {
    const subnets = new Map();
    Object.entries(os.networkInterfaces()).forEach(([name, addresses]) => {
        (addresses || [])
            .filter((entry: any) => entry.family === 'IPv4' && !entry.internal)
            .forEach((entry: any) => {
                const found = subnet(entry.address, prefixOf(entry.netmask), name);
                if (!subnets.has(found.cidr)) {
                    subnets.set(found.cidr, found);
                }
            });
    });
    return [...subnets.values()];
};

var givenSubnet = (cidr: any) => {
    const match = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr || '');
    if (!match || Number(match[2]) > 32) {
        console.error(`--subnet wants an address and prefix like 192.168.1.0/24, not ${cidr}`);
        process.exit(2);
    }
    return subnet(match[1], Number(match[2]), 'given');
};

var probe = async (host: any) => {
    try {
        const response = await fetch(`http://${host}:${port}${API_BASE}/auth/providers`, {
            signal: AbortSignal.timeout(timeoutMs)
        });
        if (!response.ok) {
            return undefined;
        }
        const body: any = await response.json();
        // shape of the public sign-in choices document
        return body && typeof body.passwordSignIn === 'boolean' && Array.isArray(body.providers)
            ? { host }
            : undefined;
    } catch {
        return undefined;
    }
};

var scan = async (hosts: any) => {
    const found: any[] = [];
    let next = 0;
    const worker = async () => {
        while (next < hosts.length) {
            const result = await probe(hosts[next++]);
            if (result) {
                found.push(result);
                console.log(`  found http://${result.host}:${port}`);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, worker));
    return found;
};

(async () => {
    const local = !process.argv.includes('--subnet');
    const targets = local
        ? [{ name: 'loopback', hosts: ['127.0.0.1', 'localhost'] }, ...localSubnets().map((net) => ({ name: net.name, hosts: hostsIn(net) }))]
        : [{ name: 'given', hosts: hostsIn(givenSubnet(argValue('--subnet'))) }];

    console.log(`scanning port ${port}${local ? ' on this machine and its networks' : ''}…`);
    let total = 0;
    for (const target of targets) {
        if (target.name !== 'loopback' && target.name !== 'given') {
            console.log(`${target.name}: ${target.hosts.length} hosts`);
        }
        total += (await scan(target.hosts)).length;
    }
    if (total === 0) {
        console.log('none found');
        process.exit(1);
    }
})();

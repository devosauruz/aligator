import { constants, open } from 'node:fs/promises';
import { isIP } from 'node:net';
import { endianness, networkInterfaces } from 'node:os';

const maxTableBytes = 16 * 1024;
const tables = ['tcp', 'tcp6', 'udp', 'udp6'];

// URL's IPv6 serializer normalizes equivalent spellings locally, without DNS.
function ipv6(address) {
  return new URL('http://[' + address + ']').hostname.slice(1, -1);
}

function interfaceAddress(address) {
  if (typeof address !== 'string' || address.length > 45 || address.includes('%')) return;
  const family = isIP(address);
  if (family === 4) {
    if (address !== '0.0.0.0' && !/^(127\.|169\.254\.)/.test(address)) return address;
  } else if (family === 6) {
    const ip = ipv6(address);
    if (ip !== '::' && ip !== '::1' && !/^fe[89ab][0-9a-f]:/.test(ip) && !ip.startsWith('::ffff:')) return ip;
  }
}

function interfaceList(source) {
  const addresses = new Set();
  let visited = 0;
  try {
    const interfaces = source.networkInterfaces();
    for (const name in interfaces) {
      for (const row of interfaces[name] ?? []) {
        if (++visited > 256) return { addresses: [...addresses], truncated: true };
        if (row.internal !== false) continue;
        const address = interfaceAddress(row.address);
        if (!address || addresses.has(address)) continue;
        if (addresses.size === 8) return { addresses: [...addresses], truncated: true };
        addresses.add(address);
      }
    }
    return { addresses: [...addresses], truncated: false };
  } catch {
    return { addresses: null, truncated: false };
  }
}

async function readTable(source, table) {
  const file = await source.open('/proc/net/' + table, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error();
    // procfs files report size zero and may return short reads. Bound both bytes and calls.
    const buffer = Buffer.alloc(maxTableBytes + 1);
    let size = 0;
    for (let i = 0; i < 6 && size < buffer.length; i++) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) return { text: buffer.toString('utf8', 0, size), partial: false };
      size += bytesRead;
    }
    const text = buffer.toString('utf8', 0, Math.min(size, maxTableBytes));
    return { text: text.slice(0, text.lastIndexOf('\n') + 1), partial: true };
  } finally {
    await file.close();
  }
}

function localAddress(hex, order) {
  // Linux prints each 32-bit address word in host byte order, including TCP6/UDP6.
  const bytes = Buffer.from(hex, 'hex');
  if (order === 'LE') bytes.swap32();
  if (bytes.length === 4) return bytes.join('.');
  return ipv6(bytes.toString('hex').match(/.{4}/g).join(':'));
}

async function listenerList(source) {
  const listeners = new Map();
  let truncated = false;
  for (const table of tables) {
    const protocol = table.startsWith('tcp') ? 'tcp' : 'udp';
    const width = table.endsWith('6') ? 32 : 8;
    const noPeer = '0'.repeat(width) + ':0000';
    try {
      const { text, partial } = await readTable(source, table);
      const [header, ...rows] = text.split('\n');
      if (!/^\s*sl\s+local_address\s+rem(?:ote)?_address\s+st\b/.test(header)) throw new Error();
      if (partial) truncated = true;
      for (const line of rows) {
        if (!line.trim()) continue;
        const match = /^\s*\d+:\s+([a-f\d]{8}|[a-f\d]{32}):([a-f\d]{4})\s+(\S+)\s+([a-f\d]{2})(?:\s|$)/i.exec(line);
        if (!match || match[1].length !== width) {
          truncated = true;
          continue;
        }
        // Only TCP_LISTEN and unconnected UDP bindings. Never return peer or process data.
        const [, hex, portHex, peer, state] = match;
        if (state.toUpperCase() !== (protocol === 'tcp' ? '0A' : '07') || peer !== noPeer) continue;
        const port = parseInt(portHex, 16);
        if (!port) continue;
        const key = table + ':' + hex.toLowerCase() + ':' + port;
        if (listeners.has(key)) continue;
        if (listeners.size === 24) return { listeners: [...listeners.values()], truncated: true };
        listeners.set(key, { protocol, address: localAddress(hex, source.order), port });
      }
    } catch {
      truncated = true;
    }
  }
  return { listeners: truncated && !listeners.size ? null : [...listeners.values()], truncated };
}

export async function networkInventory(source = {
  platform: process.platform, arch: process.arch, order: endianness(), networkInterfaces, open,
}) {
  const platform = ['linux', 'darwin'].includes(source.platform) ? source.platform : 'other';
  const arch = ['x64', 'arm64'].includes(source.arch) ? source.arch : 'other';
  const addresses = interfaceList(source);
  const sockets = platform === 'linux' ? await listenerList(source) : { listeners: null, truncated: false };
  return {
    platform, arch, addresses: addresses.addresses, listeners: sockets.listeners,
    truncated: addresses.truncated || sockets.truncated,
  };
}

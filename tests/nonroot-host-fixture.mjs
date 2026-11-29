// Runner-owned private Unix socket. It models access to the user-bus mount;
// this is a transport/ownership fixture, not a real systemd user manager.
import fs from 'node:fs';
import net from 'node:net';
const socket = process.argv[2];
const server = net.createServer(connection => connection.end('owner-only-bus-fixture'));
server.listen(socket, () => { fs.chmodSync(socket, 0o600); fs.writeFileSync(`${socket}.ready`, 'ready'); });

import { spawn } from 'node:child_process';
import { createGateway } from './gateway.mjs';
import { superviseChild } from '../pi-launch/child-shutdown.mjs';
// Keep the upstream unexposed on container loopback. The front listener owns
// the configured public port; Quadlet still publishes only host loopback.
const port = Number(process.env.PORT || 30141);
const upstreamPort = port === 30142 ? 30143 : 30142;
const server = createGateway({ agentDir: process.env.PI_CODING_AGENT_DIR, upstreamPort });
const child = spawn(process.execPath, ['/usr/local/lib/pi-paseo-ha/launch.mjs', ...process.argv.slice(2)], {
  stdio: 'inherit', env: { ...process.env, PI_WEB_HOSTNAME: '127.0.0.1', PORT: String(upstreamPort) },
});
server.on('error', () => { console.error('Settings listener unavailable.'); child.kill('SIGTERM'); });
server.listen(port, process.env.PI_WEB_HOSTNAME || '127.0.0.1');
superviseChild(child, { name: 'Agent Connect', killAfterMs: 5500, cleanupTimeoutMs: 1000, deadlineMs: 6000,
  cleanup: async () => { server.close(); server.closeAllConnections(); } });

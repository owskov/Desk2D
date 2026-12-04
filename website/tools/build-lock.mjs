// One writer at a time per website/ folder: every process that deletes or publishes shared output
// (build-app.mjs, build.mjs, the clean-up in run-build.mjs) takes this lock itself and holds it for as long
// as it writes. No lock is ever inherited, so killing one process can never leave another writing unlocked.
// Each step is complete on its own (build-app replaces .app-build, build.mjs stages and renames dist/), so a
// build that runs between two steps of another one only ever sees consistent output.
//
// The lock is a listening local socket owned by the build process — a named pipe on Windows, an abstract
// socket on Linux (Node 20.8+), a loopback TCP port elsewhere — named after this folder. Binding it is atomic, and the
// operating system releases it the moment the process ends, however it ends (normal exit, crash, kill -9).
// So there is no lock file, nothing stale to take over and no takeover race.
import { createHash } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

const lockAddress = (site) => {
  const id = createHash('sha256').update(path.resolve(site).toLowerCase()).digest('hex');
  const name = `desk2d-website-build-${id.slice(0, 24)}`;
  if (process.platform === 'win32') return { path: `\\\\.\\pipe\\${name}` };
  if (process.platform === 'linux') return { path: `\0${name}` };
  return { host: '127.0.0.1', port: 40000 + (parseInt(id.slice(0, 8), 16) % 20000), exclusive: true };
};

export const acquireBuildLock = async (site) => {
  const server = net.createServer((socket) => socket.destroy());
  const address = lockAddress(site);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, resolve);
    });
  } catch (err) {
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      console.error(`\n✖ Another build is running in ${site} — wait for it to finish, then try again.`);
      process.exit(2);
    }
    throw err;
  }
  server.unref(); // holding the lock must not keep the process alive
  return () => server.close();
};

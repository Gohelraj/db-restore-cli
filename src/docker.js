const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');
const { runSync } = require('./exec');

const LABEL = 'db-restore.managed';
const DEFAULT_PG_MAJOR = 17;
const MIN_PG_MAJOR = 12;
const CONTAINER_DUMP_DIR = '/tmp/db-restore';

function dockerAvailable() {
    return runSync('docker', ['info', '--format', '{{.ServerVersion}}'], { allowFail: true }).code === 0;
}

// pg_restore must be at least as new as the pg_dump that wrote the archive.
function choosePostgresMajor({ server, tool }, override) {
    if (override) return Number(override);
    const wanted = Math.max(server || 0, tool || 0);
    return wanted >= MIN_PG_MAJOR ? wanted : DEFAULT_PG_MAJOR;
}

function imageFor(major) {
    return `postgres:${major}-alpine`;
}

function containerNameFor(dbName) {
    return `db-restore-${dbName}`.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
}

function portFree(port) {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => server.close(() => resolve(true)));
        server.listen(port, '127.0.0.1');
    });
}

async function findFreePort(start = 54320, attempts = 100) {
    for (let port = start; port < start + attempts; port++) {
        if (await portFree(port)) return port;
    }
    throw new Error(`No free port found between ${start} and ${start + attempts}`);
}

function containerExists(name) {
    return runSync('docker', ['container', 'inspect', name], { allowFail: true }).code === 0;
}

function ensureImage(image) {
    if (runSync('docker', ['image', 'inspect', image], { allowFail: true }).code === 0) return;
    console.log(`🐳 Pulling ${image}...`);
    const res = spawnSync('docker', ['pull', image], { stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`docker pull ${image} failed`);
}

async function startContainer({ name, image, dbName }) {
    ensureImage(image);
    const port = await findFreePort();
    console.log(`🐳 Starting container ${name} (${image}) on 127.0.0.1:${port}...`);
    runSync('docker', [
        'run', '-d',
        '--name', name,
        '--label', `${LABEL}=true`,
        '--label', `db-restore.database=${dbName}`,
        '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
        '-p', `127.0.0.1:${port}:5432`,
        image
    ]);
    return port;
}

async function waitUntilReady(name, timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        // TCP check: the image's init-time server only listens on the unix socket.
        if (runSync('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { allowFail: true }).code === 0) return;
        await new Promise(r => setTimeout(r, 1000));
    }
    throw new Error(`Container ${name} did not become ready within ${timeoutMs / 1000}s (see: docker logs ${name})`);
}

function copyIntoContainer(name, localPath) {
    runSync('docker', ['exec', name, 'mkdir', '-p', CONTAINER_DUMP_DIR]);
    const target = `${CONTAINER_DUMP_DIR}/${path.basename(localPath)}`;
    console.log('🐳 Copying dump into container...');
    runSync('docker', ['cp', localPath, `${name}:${target}`]);
    return target;
}

function removeDumpFromContainer(name) {
    runSync('docker', ['exec', name, 'rm', '-rf', CONTAINER_DUMP_DIR], { allowFail: true });
}

function removeContainer(name) {
    return runSync('docker', ['rm', '-f', '-v', name], { allowFail: true }).code === 0;
}

function listManagedContainers() {
    const res = runSync('docker', ['ps', '-a', '--filter', `label=${LABEL}=true`, '--format', '{{json .}}'], { allowFail: true });
    if (res.code !== 0) return [];
    return res.stdout.split('\n').filter(Boolean).map(line => {
        const c = JSON.parse(line);
        const labels = Object.fromEntries((c.Labels || '').split(',').map(kv => kv.split('=')));
        return { name: c.Names, status: c.Status, createdAt: c.CreatedAt, image: c.Image, ports: c.Ports, database: labels['db-restore.database'] };
    });
}

module.exports = {
    dockerAvailable,
    choosePostgresMajor,
    imageFor,
    containerNameFor,
    containerExists,
    startContainer,
    waitUntilReady,
    copyIntoContainer,
    removeDumpFromContainer,
    removeContainer,
    listManagedContainers
};

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runSync } = require('./exec');

const SERVICE = 'db-restore-cli';

// Only checks that the binary can be spawned; exit codes of help commands vary.
const binaryExists = (cmd, args) => runSync(cmd, args, { allowFail: true }).code !== -1;

function accountFor({ user, host, port }) {
    return `${user}@${host}:${port}`;
}

const backends = {
    keychain: {
        label: 'macOS Keychain',
        available: () => process.platform === 'darwin' && binaryExists('security', ['help']),
        get: (account) => {
            const r = runSync('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], { allowFail: true });
            return r.code === 0 ? r.stdout.replace(/\n$/, '') : null;
        },
        set: (account, secret) => {
            runSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-l', 'db-restore PostgreSQL password', '-w', secret]);
        },
        remove: (account) => runSync('security', ['delete-generic-password', '-s', SERVICE, '-a', account], { allowFail: true })
    },
    'secret-service': {
        label: 'Secret Service (libsecret)',
        available: () => process.platform === 'linux' && binaryExists('secret-tool', ['--version']),
        get: (account) => {
            const r = runSync('secret-tool', ['lookup', 'service', SERVICE, 'account', account], { allowFail: true });
            return r.code === 0 && r.stdout ? r.stdout.replace(/\n$/, '') : null;
        },
        set: (account, secret) => {
            runSync('secret-tool', ['store', '--label=db-restore PostgreSQL password', 'service', SERVICE, 'account', account], { input: secret });
        },
        remove: (account) => runSync('secret-tool', ['clear', 'service', SERVICE, 'account', account], { allowFail: true })
    },
    dpapi: {
        label: 'Windows DPAPI (encrypted for your user account)',
        available: () => process.platform === 'win32',
        // DPAPI ciphertext is stored in the config file; only this Windows user can decrypt it.
        encrypt: (secret) => runSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
            '$s = [Console]::In.ReadToEnd(); ConvertTo-SecureString -String $s -AsPlainText -Force | ConvertFrom-SecureString'],
        { input: secret }).stdout.trim(),
        decrypt: (cipher) => {
            const r = runSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
                '$c = [Console]::In.ReadToEnd().Trim(); $s = ConvertTo-SecureString -String $c; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))'],
            { input: cipher, allowFail: true });
            return r.code === 0 ? r.stdout.replace(/\r?\n$/, '') : null;
        }
    }
};

function detectBackend() {
    if (process.platform === 'darwin' && backends.keychain.available()) return 'keychain';
    if (process.platform === 'linux' && backends['secret-service'].available()) return 'secret-service';
    if (process.platform === 'win32') return 'dpapi';
    return 'pgpass';
}

function pgpassPath() {
    if (process.env.PGPASSFILE) return process.env.PGPASSFILE;
    return process.platform === 'win32'
        ? path.join(process.env.APPDATA || os.homedir(), 'postgresql', 'pgpass.conf')
        : path.join(os.homedir(), '.pgpass');
}

function escapePgpass(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/:/g, '\\:');
}

function writePgpass({ host, port, user }, secret) {
    const file = pgpassPath();
    const prefix = `${escapePgpass(host)}:${escapePgpass(port)}:*:${escapePgpass(user)}:`;
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
    const lines = existing.filter(l => l && !l.startsWith(prefix));
    lines.push(prefix + escapePgpass(secret));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    return file;
}

/**
 * Stores the password and returns the config fields to persist (never the plaintext password).
 */
function storePassword(conn, secret, backend = detectBackend()) {
    if (!secret) return { PG_PASSWORD_STORE: 'none' };
    const account = accountFor(conn);
    if (backend === 'keychain' || backend === 'secret-service') {
        backends[backend].set(account, secret);
        return { PG_PASSWORD_STORE: backend };
    }
    if (backend === 'dpapi') {
        return { PG_PASSWORD_STORE: 'dpapi', PG_PASSWORD_DPAPI: backends.dpapi.encrypt(secret) };
    }
    writePgpass(conn, secret);
    return { PG_PASSWORD_STORE: 'pgpass' };
}

/**
 * Returns the password, or null when libpq should resolve it itself (pgpass/trust auth).
 */
function loadPassword(conn, config) {
    const store = config.PG_PASSWORD_STORE;
    try {
        if (store === 'keychain' || store === 'secret-service') return backends[store].get(accountFor(conn));
        if (store === 'dpapi' && config.PG_PASSWORD_DPAPI) return backends.dpapi.decrypt(config.PG_PASSWORD_DPAPI);
    } catch (e) {
        console.warn(`⚠️  Could not read password from ${store}: ${e.message}`);
    }
    return null;
}

function describeStore(store) {
    if (store === 'pgpass') return `pgpass file (${pgpassPath()})`;
    if (store === 'none' || !store) return 'not stored (trust auth, PGPASSWORD or pgpass)';
    return backends[store] ? backends[store].label : store;
}

module.exports = { storePassword, loadPassword, detectBackend, describeStore, pgpassPath, escapePgpass };

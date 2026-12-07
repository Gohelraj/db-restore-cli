const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const PlatformUtils = require('./platform-utils');

const WORKSPACE_VERSIONS = ['workspace6', 'workspace5', 'workspace4'];

// DBeaver encrypts saved credentials (credentials-config.json) with AES-128-CBC and this
// built-in key; the random IV is prepended to the ciphertext. Same format DBeaver writes itself.
const CREDENTIALS_KEY = Buffer.from('babb4a9f774ab853c96c2d653dfe544a', 'hex');

function encryptCredentials(obj) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-128-cbc', CREDENTIALS_KEY, iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
}

function decryptCredentials(buf) {
    const decipher = crypto.createDecipheriv('aes-128-cbc', CREDENTIALS_KEY, buf.subarray(0, 16));
    return JSON.parse(Buffer.concat([decipher.update(buf.subarray(16)), decipher.final()]).toString('utf8'));
}

function candidateWorkspaces() {
    const home = os.homedir();
    if (process.platform === 'darwin') {
        return [
            path.join(home, 'Library', 'DBeaverData', 'workspace6'),
            path.join(home, 'Documents', 'DBeaver', 'workspace6'),
            path.join(home, '.dbeaver', 'workspace6')
        ];
    }
    if (process.platform === 'win32') {
        return [
            path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'DBeaverData', 'workspace6'),
            path.join(home, 'Documents', 'DBeaver', 'workspace6')
        ];
    }
    const bases = [
        path.join(home, 'snap', 'dbeaver-ce', 'current', '.local', 'share', 'DBeaverData'),
        path.join(home, 'snap', 'dbeaver-ce', 'common', '.local', 'share', 'DBeaverData'),
        path.join(home, '.var', 'app', 'io.dbeaver.DBeaverCommunity', 'data', 'DBeaverData'),
        path.join(home, '.var', 'app', 'io.dbeaver.DBeaverCommunity', 'config', 'DBeaverData'),
        path.join(home, '.local', 'share', 'DBeaverData'),
        path.join(home, '.dbeaver'),
        path.join(home, '.config', 'dbeaver'),
        path.join(home, 'dbeaver'),
        path.join(home, 'Documents', 'DBeaver'),
        '/opt/dbeaver',
        '/usr/share/dbeaver'
    ];
    const types = PlatformUtils.detectDbeaverInstallationType() || [];
    const rank = (p) => {
        if (types.includes('snap') && p.includes(`${path.sep}snap${path.sep}`)) return 0;
        if (types.includes('flatpak') && p.includes('.var')) return 0;
        return 1;
    };
    return bases.sort((a, b) => rank(a) - rank(b)).flatMap(b => WORKSPACE_VERSIONS.map(v => path.join(b, v)));
}

class DBeaverManager {
    constructor() {
        this.dataSourcesFile = null;
        this.backedUp = new Set();
    }

    get credentialsFile() {
        return path.join(path.dirname(this.dataSourcesFile), 'credentials-config.json');
    }

    backupOnce(file) {
        if (this.backedUp.has(file) || !fs.existsSync(file)) return;
        fs.copyFileSync(file, `${file}.bak`);
        this.backedUp.add(file);
    }

    detect() {
        for (const workspace of candidateWorkspaces()) {
            if (!fs.existsSync(workspace)) continue;
            for (const rel of [path.join('General', '.dbeaver'), '.dbeaver', '']) {
                const dir = path.join(workspace, rel);
                if (fs.existsSync(dir)) {
                    this.dataSourcesFile = path.join(dir, 'data-sources.json');
                    return true;
                }
            }
        }
        return false;
    }

    read() {
        if (!fs.existsSync(this.dataSourcesFile)) return { folders: {}, connections: {} };
        return JSON.parse(fs.readFileSync(this.dataSourcesFile, 'utf8'));
    }

    write(data) {
        this.backupOnce(this.dataSourcesFile);
        fs.mkdirSync(path.dirname(this.dataSourcesFile), { recursive: true });
        fs.writeFileSync(this.dataSourcesFile, JSON.stringify(data, null, 2));
    }

    /** Throws if the file exists but can't be decrypted (e.g. a DBeaver master password is set). */
    readCredentials() {
        if (!fs.existsSync(this.credentialsFile)) return {};
        try {
            return decryptCredentials(fs.readFileSync(this.credentialsFile));
        } catch {
            throw new Error(`cannot read ${this.credentialsFile} (custom encryption or master password?)`);
        }
    }

    writeCredentials(creds) {
        this.backupOnce(this.credentialsFile);
        fs.writeFileSync(this.credentialsFile, encryptCredentials(creds), { mode: 0o600 });
    }

    listFolders() {
        return Object.keys(this.read().folders || {});
    }

    /**
     * Adds a PostgreSQL connection. The password never goes into data-sources.json (plain text);
     * with savePassword it is stored in credentials-config.json the way DBeaver saves it,
     * otherwise DBeaver prompts for it. Returns { id, passwordSaved, warning }.
     */
    addConnection({ dbName, folderName, connectionName, host, port, user, password, savePassword = true }) {
        const data = this.read();
        data.connections = data.connections || {};
        data.folders = data.folders || {};
        if (folderName && !data.folders[folderName]) data.folders[folderName] = {};

        const id = `postgres-jdbc-${Date.now().toString(16)}-${crypto.randomBytes(8).toString('hex')}`;
        let passwordSaved = false;
        let warning = null;
        if (password && savePassword) {
            try {
                const creds = this.readCredentials();
                creds[id] = { '#connection': { user: String(user), password: String(password) } };
                // Written before data-sources.json so a connection never points at missing credentials.
                this.writeCredentials(creds);
                passwordSaved = true;
            } catch (error) {
                warning = `Password not saved to DBeaver: ${error.message}`;
            }
        }

        data.connections[id] = {
            provider: 'postgresql',
            driver: 'postgres-jdbc',
            name: connectionName || dbName,
            'save-password': !password || passwordSaved,
            folder: folderName,
            configuration: {
                host: String(host),
                port: String(port),
                database: dbName,
                url: `jdbc:postgresql://${host}:${port}/${dbName}`,
                configurationType: 'MANUAL',
                type: 'dev',
                closeIdleConnection: true,
                'provider-properties': {
                    '@dbeaver-show-non-default-db@': 'false',
                    '@dbeaver-chosen-role@': ''
                },
                'auth-model': 'native',
                user: String(user)
            }
        };
        this.write(data);
        return { id, passwordSaved, warning };
    }

    /**
     * Removes connections by id, or by database name on the given host/port. Returns count removed.
     */
    removeConnections({ ids = [], database, host, port }) {
        if (!this.dataSourcesFile || !fs.existsSync(this.dataSourcesFile)) return 0;
        const data = this.read();
        const removedIds = [];
        for (const [id, conn] of Object.entries(data.connections || {})) {
            const cfg = conn.configuration || {};
            const byId = ids.includes(id);
            const byDb = database && cfg.database === database && String(cfg.port) === String(port) && String(cfg.host) === String(host);
            if (byId || byDb) {
                delete data.connections[id];
                removedIds.push(id);
            }
        }
        const removed = removedIds.length;
        if (removed) {
            this.write(data);
            this.removeCredentials(removedIds);
        }
        return removed;
    }

    removeCredentials(ids) {
        try {
            const creds = this.readCredentials();
            const present = ids.filter(id => id in creds);
            if (!present.length) return;
            present.forEach(id => delete creds[id]);
            this.writeCredentials(creds);
        } catch {
            // Unreadable credentials file: leave it alone; orphaned entries are harmless to DBeaver.
        }
    }
}

module.exports = DBeaverManager;
module.exports.encryptCredentials = encryptCredentials;
module.exports.decryptCredentials = decryptCredentials;

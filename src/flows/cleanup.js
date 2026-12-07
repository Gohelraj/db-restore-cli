const path = require('path');
const CONFIG = require('../../config');
const ConfigManager = require('../config-manager');
const ui = require('../ui');
const history = require('../history');
const docker = require('../docker');
const naming = require('../naming');
const DBeaverManager = require('../dbeaver');
const { PostgresClient } = require('../postgres');
const { commandExists } = require('../exec');
const { formatFileSize, parseAge, formatDuration } = require('../format');

function dateFromName(name) {
    const m = /(\d{4})_(\d{2})_(\d{2})$/.exec(name);
    return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`) : null;
}

function parseDockerDate(text) {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/.exec(text || '');
    return m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : null;
}

function age(date) {
    if (!date) return 'age unknown';
    const days = (Date.now() - date.getTime()) / 86400e3;
    return days >= 1 ? `${Math.floor(days)}d old` : `${formatDuration((Date.now() - date.getTime()) / 1000)} old`;
}

/**
 * Finds databases on the configured server that this tool created (from history, or by
 * generated-name pattern for restores made by older versions) plus managed containers.
 */
function findCandidates(pg) {
    const entries = history.load();
    const candidates = [];
    const { host, port } = CONFIG.postgres;

    if (pg) {
        const dbs = pg.listDatabases();
        for (const db of dbs) {
            const entry = entries.find(e => e.target !== 'docker' && e.database === db.name && String(e.port) === String(port) && e.host === host);
            if (!entry && !naming.looksGenerated(db.name)) continue;
            candidates.push({
                kind: 'database',
                name: db.name,
                size: db.sizeBytes,
                date: entry ? new Date(entry.timestamp) : dateFromName(db.name),
                origin: entry ? 'history' : 'name pattern',
                entry
            });
        }
    }

    for (const c of docker.listManagedContainers()) {
        const entry = entries.find(e => e.container === c.name);
        candidates.push({
            kind: 'container',
            name: c.name,
            database: c.database,
            status: c.status,
            date: entry ? new Date(entry.timestamp) : parseDockerDate(c.createdAt),
            origin: 'docker',
            entry
        });
    }
    return candidates.sort((a, b) => (a.date ? a.date.getTime() : 0) - (b.date ? b.date.getTime() : 0));
}

function label(c) {
    if (c.kind === 'container') return `🐳 ${c.name} (db ${c.database || '?'}, ${c.status}, ${age(c.date)})`;
    return `🗄️  ${c.name} (${formatFileSize(c.size)}, ${age(c.date)}, via ${c.origin})`;
}

async function runCleanup(opts) {
    console.log('🧹 Clean up restored databases\n');

    let pg = null;
    if (commandExists('psql')) {
        const client = new PostgresClient({ target: 'local', ...CONFIG.postgres, logDir: path.join(ConfigManager.getConfigDir(), 'logs') });
        if (client.isReady()) pg = client;
        else console.log(`⚠️  PostgreSQL at ${CONFIG.postgres.host}:${CONFIG.postgres.port} is not reachable; only Docker containers will be listed`);
    } else {
        console.log('⚠️  psql not found; only Docker containers will be listed');
    }

    let candidates = findCandidates(pg);
    if (opts.olderThan) {
        const ms = parseAge(opts.olderThan);
        if (!ms) throw new Error('--older-than expects a value like 30d, 12h or 2w');
        candidates = candidates.filter(c => c.date && Date.now() - c.date.getTime() >= ms);
    }

    if (!candidates.length) {
        console.log('✅ Nothing to clean up');
        return;
    }

    let selected;
    if (ui.isInteractive() && !opts.yes) {
        const total = candidates.filter(c => c.size).reduce((s, c) => s + c.size, 0);
        const idx = await ui.multiSelect('🧹 Select restores to remove', candidates.map(label), {
            description: `${candidates.length} candidate(s), ${formatFileSize(total)} in databases. Only databases created by this tool are listed.`
        });
        selected = idx.map(i => candidates[i]);
    } else {
        selected = candidates;
    }

    if (!selected.length) {
        console.log('Nothing selected');
        return;
    }

    console.log('\nWill remove:');
    selected.forEach(c => console.log(`  • ${label(c)}`));
    if (opts.dryRun) {
        console.log('\n(dry run, nothing removed)');
        return;
    }
    if (!naming.isLocalHost(CONFIG.postgres.host) && selected.some(c => c.kind === 'database')) {
        console.log(`\n🛑 Databases are on a remote server (${CONFIG.postgres.host})`);
    }
    if (!await ui.confirm(`\nPermanently remove ${selected.length} item(s)?`, { assumeYes: opts.yes })) {
        console.log('❌ Cancelled');
        return;
    }

    const dbeaver = new DBeaverManager();
    const hasDbeaver = dbeaver.detect();
    let removed = 0;
    for (const c of selected) {
        try {
            if (c.kind === 'database') {
                pg.dropDatabase(c.name);
                if (hasDbeaver) {
                    dbeaver.removeConnections({ ids: c.entry && c.entry.dbeaverConnectionId ? [c.entry.dbeaverConnectionId] : [], database: c.name, host: CONFIG.postgres.host, port: CONFIG.postgres.port });
                }
                history.removeWhere(e => e.target !== 'docker' && e.database === c.name && e.host === CONFIG.postgres.host && String(e.port) === String(CONFIG.postgres.port));
            } else {
                console.log(`🐳 Removing container ${c.name}...`);
                docker.removeContainer(c.name);
                if (hasDbeaver && c.entry) {
                    dbeaver.removeConnections({ ids: c.entry.dbeaverConnectionId ? [c.entry.dbeaverConnectionId] : [], database: c.entry.database, host: c.entry.host, port: c.entry.port });
                }
                history.removeWhere(e => e.container === c.name);
            }
            removed++;
        } catch (error) {
            console.warn(`⚠️  Could not remove ${c.name}: ${error.message}`);
        }
    }
    console.log(`\n✅ Removed ${removed} of ${selected.length} item(s)${hasDbeaver ? ' (and their DBeaver connections)' : ''}`);
}

function printHistory() {
    const entries = history.load();
    if (!entries.length) {
        console.log('No restores recorded yet.');
        return;
    }
    entries.slice(0, 20).forEach((e, i) => console.log(`${String(i + 1).padStart(2)}. ${history.describe(e)}`));
    console.log(`\nHistory file: ${history.historyFile()}`);
}

module.exports = { runCleanup, printHistory, findCandidates, dateFromName, parseDockerDate };

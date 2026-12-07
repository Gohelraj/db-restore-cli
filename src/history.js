const fs = require('fs');
const path = require('path');
const ConfigManager = require('./config-manager');

const MAX_ENTRIES = 100;

function historyFile() {
    return path.join(ConfigManager.getConfigDir(), 'history.json');
}

function load() {
    try {
        const data = JSON.parse(fs.readFileSync(historyFile(), 'utf8'));
        return Array.isArray(data) ? data : [];
    } catch {
        return [];
    }
}

function save(entries) {
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.writeFileSync(historyFile(), JSON.stringify(entries.slice(0, MAX_ENTRIES), null, 2), { mode: 0o600 });
}

function add(entry) {
    const entries = load();
    entries.unshift({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, timestamp: new Date().toISOString(), ...entry });
    save(entries);
}

function removeWhere(predicate) {
    save(load().filter(e => !predicate(e)));
}

function describe(entry) {
    const when = entry.timestamp.replace('T', ' ').slice(0, 16);
    const where = entry.target === 'docker' ? ' 🐳' : '';
    const source = entry.source === 'cloud'
        ? `${entry.env}/${entry.service} ← ${entry.backupFile}`
        : `local ← ${path.basename(entry.localPath || '')}`;
    return `${when}  ${entry.database}${where}  (${source})`;
}

module.exports = { load, add, removeWhere, describe, historyFile };

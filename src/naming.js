const path = require('path');
const { MAX_IDENT_LENGTH } = require('./sql');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '']);

function sanitizeForDbName(text) {
    return String(text).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'db';
}

function truncate(name) {
    return Buffer.byteLength(name) > MAX_IDENT_LENGTH ? name.slice(0, MAX_IDENT_LENGTH) : name;
}

function stripArchiveExtensions(filename) {
    return path.basename(filename).replace(/(\.tar\.gz|\.tgz|\.sql\.gz|\.dump\.gz|\.tar|\.gz|\.sql|\.dump|\.backup|\.dmp)$/i, '');
}

function getServiceFromFilename(filename) {
    const serviceName = stripArchiveExtensions(filename)
        .replace(/[-_]\d{4}[-_]\d{2}[-_]\d{2}.*$/, '')
        .replace(/[-_]\d{14}.*$/, '')
        .replace(/[-_]\d{8}.*$/, '')
        .replace(/[-_]backup.*$/i, '')
        .replace(/[-_]dump.*$/i, '');
    return serviceName || 'unknown_service';
}

function extractBackupDate(filename) {
    const match = String(filename).match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})/);
    return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function today() {
    return new Date().toISOString().split('T')[0];
}

function generateCloudDatabaseName(env, serviceName, backupFilename) {
    const date = (extractBackupDate(backupFilename) || today()).replace(/-/g, '_');
    return truncate(`${sanitizeForDbName(env)}_${sanitizeForDbName(serviceName)}_${date}`);
}

function generateLocalDatabaseName(filename) {
    return truncate(`${sanitizeForDbName(getServiceFromFilename(filename))}_local_${today().replace(/-/g, '_')}`);
}

// Matches names produced by generateCloudDatabaseName / generateLocalDatabaseName.
const GENERATED_NAME_PATTERN = /^(?:(dev|stage|prod)_.+|.+_local)_\d{4}_\d{2}_\d{2}$/;

function looksGenerated(dbName) {
    return GENERATED_NAME_PATTERN.test(dbName);
}

function isLocalHost(host) {
    return LOCAL_HOSTS.has(String(host || '').toLowerCase());
}

function isProdLike({ env, dbName, host, target }) {
    if (target === 'docker') return false;
    return env === 'prod' || /prod/i.test(dbName || '') || !isLocalHost(host);
}

function getDbeaverFolderName({ sourceType, env, isUbuntu }) {
    if (isUbuntu) {
        const ubuntu = { dev: 'PostgreSQL - Development', stage: 'PostgreSQL - Staging', prod: 'PostgreSQL - Production' };
        return (sourceType === 'cloud' && ubuntu[env]) || 'PostgreSQL - Local Restores';
    }
    const others = { dev: 'Postgres - 1.DEV', stage: 'Postgres - 2.STAGE', prod: 'Postgres - 3.PROD' };
    return (sourceType === 'cloud' && others[env]) || '2.Postgres - LOCAL';
}

function generateConnectionName({ dbName, sourceType, env, backupFilename, isUbuntu, target }) {
    const date = today();
    const dockerTag = target === 'docker' ? ' [docker]' : '';
    if (sourceType === 'local') {
        if (isUbuntu) return `${dbName} - Local Restore (${getServiceFromFilename(backupFilename || 'unknown')}) - ${date}${dockerTag}`;
        return `${dbName} [LOCAL] - Restored ${date}${dockerTag}`;
    }
    const backupDate = extractBackupDate(backupFilename || '');
    const backupDateStr = backupDate ? `[${backupDate}]` : '';
    if (isUbuntu) {
        const envName = env.charAt(0).toUpperCase() + env.slice(1);
        return `${dbName} - ${envName} ${backupDateStr} - Restored ${date}${dockerTag}`;
    }
    return `${dbName} ${backupDateStr} - Restored ${date} (${env.toUpperCase()})${dockerTag}`;
}

module.exports = {
    getServiceFromFilename,
    extractBackupDate,
    generateCloudDatabaseName,
    generateLocalDatabaseName,
    looksGenerated,
    isLocalHost,
    isProdLike,
    getDbeaverFolderName,
    generateConnectionName,
    sanitizeForDbName
};

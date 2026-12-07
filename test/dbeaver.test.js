const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const DBeaverManager = require('../src/dbeaver');
const { decryptCredentials, encryptCredentials } = DBeaverManager;
const { tmpDir } = require('./helpers');

function manager() {
    const m = new DBeaverManager();
    m.dataSourcesFile = path.join(tmpDir(), 'data-sources.json');
    return m;
}

const conn = { dbName: 'dev_orders_2025_01_31', folderName: 'Dev', host: 'localhost', port: 5432, user: 'postgres' };

test('credentials round-trip in DBeaver format (IV prefix + AES-128-CBC)', () => {
    const buf = encryptCredentials({ a: { '#connection': { user: 'u', password: 'p' } } });
    assert.equal((buf.length - 16) % 16, 0);
    assert.deepEqual(decryptCredentials(buf), { a: { '#connection': { user: 'u', password: 'p' } } });
});

test('addConnection saves the password encrypted, never in data-sources.json', () => {
    const m = manager();
    const { id, passwordSaved } = m.addConnection({ ...conn, password: 's3cret' });
    assert.ok(passwordSaved);
    const ds = fs.readFileSync(m.dataSourcesFile, 'utf8');
    assert.ok(!ds.includes('s3cret'));
    assert.equal(JSON.parse(ds).connections[id]['save-password'], true);
    assert.ok(!fs.readFileSync(m.credentialsFile).includes('s3cret'));
    assert.deepEqual(m.readCredentials()[id], { '#connection': { user: 'postgres', password: 's3cret' } });
});

test('existing credentials are kept and removed connections are cleaned up', () => {
    const m = manager();
    fs.writeFileSync(m.credentialsFile, encryptCredentials({ other: { '#connection': { user: 'x', password: 'y' } } }));
    const { id } = m.addConnection({ ...conn, password: 'pw' });
    assert.deepEqual(Object.keys(m.readCredentials()).sort(), [id, 'other'].sort());
    assert.equal(m.removeConnections({ ids: [id] }), 1);
    assert.deepEqual(Object.keys(m.readCredentials()), ['other']);
});

test('savePassword: false leaves DBeaver to prompt', () => {
    const m = manager();
    const { id, passwordSaved } = m.addConnection({ ...conn, password: 'pw', savePassword: false });
    assert.equal(passwordSaved, false);
    assert.equal(m.read().connections[id]['save-password'], false);
    assert.ok(!fs.existsSync(m.credentialsFile));
});

test('unreadable credentials file is not overwritten', () => {
    const m = manager();
    const junk = Buffer.from('not encrypted by dbeaver at all!');
    fs.writeFileSync(m.credentialsFile, junk);
    const { id, passwordSaved, warning } = m.addConnection({ ...conn, password: 'pw' });
    assert.equal(passwordSaved, false);
    assert.match(warning, /cannot read/);
    assert.equal(m.read().connections[id]['save-password'], false);
    assert.deepEqual(fs.readFileSync(m.credentialsFile), junk);
});

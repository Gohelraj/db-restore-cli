const test = require('node:test');
const assert = require('node:assert/strict');
const naming = require('../src/naming');
const { validateDatabaseName, quoteIdent, quoteLiteral } = require('../src/sql');

const today = new Date().toISOString().split('T')[0].replace(/-/g, '_');

test('getServiceFromFilename strips dates, suffixes and extensions', () => {
    assert.equal(naming.getServiceFromFilename('orders-service_2025-12-01.tar.gz'), 'orders-service');
    assert.equal(naming.getServiceFromFilename('billing_20251201.sql.gz'), 'billing');
    assert.equal(naming.getServiceFromFilename('users_20251201123045.dump'), 'users');
    assert.equal(naming.getServiceFromFilename('inventory-backup.sql'), 'inventory');
    assert.equal(naming.getServiceFromFilename('payments_dump_final.tar'), 'payments');
    assert.equal(naming.getServiceFromFilename('.sql'), 'unknown_service');
});

test('extractBackupDate handles separators', () => {
    assert.equal(naming.extractBackupDate('svc_2025-03-04.tar.gz'), '2025-03-04');
    assert.equal(naming.extractBackupDate('svc_20250304.tar.gz'), '2025-03-04');
    assert.equal(naming.extractBackupDate('svc.tar.gz'), null);
});

test('generated database names are valid and recognisable', () => {
    const cloud = naming.generateCloudDatabaseName('dev', 'orders-service', 'orders_2025-12-01.tar.gz');
    assert.equal(cloud, 'dev_orders_service_2025_12_01');
    assert.equal(validateDatabaseName(cloud), null);
    assert.ok(naming.looksGenerated(cloud));

    const local = naming.generateLocalDatabaseName('billing_2024-01-01.sql');
    assert.equal(local, `billing_local_${today}`);
    assert.ok(naming.looksGenerated(local));

    assert.ok(!naming.looksGenerated('orders'));
    assert.ok(!naming.looksGenerated('postgres'));
});

test('generated names are truncated to 63 bytes', () => {
    const name = naming.generateCloudDatabaseName('stage', 'x'.repeat(100), 'a_2025-01-01.tar.gz');
    assert.ok(Buffer.byteLength(name) <= 63);
});

test('validateDatabaseName rejects shell and SQL metacharacters', () => {
    assert.equal(validateDatabaseName('good_name-1.2'), null);
    for (const bad of ['', 'a b', 'x;rm -rf /', 'a"b', "a'b", '-flag', '.hidden', 'a$(id)', 'x'.repeat(64)]) {
        assert.notEqual(validateDatabaseName(bad), null, bad);
    }
});

test('SQL quoting escapes embedded quotes', () => {
    assert.equal(quoteIdent('we"ird'), '"we""ird"');
    assert.equal(quoteLiteral("o'brien"), "'o''brien'");
});

test('isProdLike flags prod env, prod names and remote hosts, never docker', () => {
    assert.ok(naming.isProdLike({ env: 'prod', dbName: 'x', host: 'localhost' }));
    assert.ok(naming.isProdLike({ env: 'dev', dbName: 'orders_prod', host: 'localhost' }));
    assert.ok(naming.isProdLike({ env: 'dev', dbName: 'x', host: 'db.internal' }));
    assert.ok(!naming.isProdLike({ env: 'dev', dbName: 'x', host: '127.0.0.1' }));
    assert.ok(!naming.isProdLike({ env: 'prod', dbName: 'prod_x', host: 'localhost', target: 'docker' }));
});

test('DBeaver folder and connection names', () => {
    assert.equal(naming.getDbeaverFolderName({ sourceType: 'cloud', env: 'stage', isUbuntu: false }), 'Postgres - 2.STAGE');
    assert.equal(naming.getDbeaverFolderName({ sourceType: 'local', env: undefined, isUbuntu: true }), 'PostgreSQL - Local Restores');
    const name = naming.generateConnectionName({ dbName: 'db1', sourceType: 'cloud', env: 'dev', backupFilename: 'x_2025-01-02.tar.gz', isUbuntu: false, target: 'docker' });
    assert.match(name, /^db1 \[2025-01-02\] - Restored \d{4}-\d{2}-\d{2} \(DEV\) \[docker\]$/);
});

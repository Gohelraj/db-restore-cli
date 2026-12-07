const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCli, UsageError } = require('../src/args');
const { compareVersions, parseVersion } = require('../src/version');
const { parseAge, formatFileSize, formatDuration } = require('../src/format');
const { classifyOutput } = require('../src/postgres');
const { choosePostgresMajor, containerNameFor, imageFor } = require('../src/docker');
const { dateFromName, parseDockerDate } = require('../src/flows/cleanup');
const { escapePgpass } = require('../src/secrets');

test('parseCli defaults to interactive restore', () => {
    const o = parseCli([]);
    assert.equal(o.command, 'restore');
    assert.equal(o.source, undefined);
    assert.equal(o.dbeaver, undefined);
    assert.equal(o.updateCheck, true);
});

test('parseCli infers source from flags', () => {
    assert.equal(parseCli(['--env', 'dev', '--service', 'x', '--latest']).source, 'cloud');
    assert.equal(parseCli(['--file', 'a.sql']).source, 'local');
    assert.equal(parseCli(['--repeat-last']).repeatLast, true);
});

test('parseCli handles commands and toggles', () => {
    assert.equal(parseCli(['cleanup', '--older-than', '14d', '--dry-run']).olderThan, '14d');
    assert.equal(parseCli(['--config']).command, 'config');
    assert.equal(parseCli(['--no-dbeaver']).dbeaver, false);
    assert.equal(parseCli(['--dbeaver']).dbeaver, true);
    assert.equal(parseCli(['-y', '--no-update-check']).updateCheck, false);
});

test('parseCli rejects invalid combinations', () => {
    for (const argv of [
        ['--bogus'],
        ['nope'],
        ['--mode', 'wipe'],
        ['--file', 'x.sql', '--env', 'dev'],
        ['--backup', 'a', '--latest'],
        ['--pg-version', 'latest'],
        ['--dbeaver', '--no-dbeaver']
    ]) {
        assert.throws(() => parseCli(argv), UsageError, argv.join(' '));
    }
});

test('version comparison', () => {
    assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
    assert.equal(compareVersions('v1.10.0', '1.9.9'), 1);
    assert.equal(compareVersions('1.2.2', 'v1.2.2'), 0);
    assert.equal(compareVersions('1.2.2', '1.3.0'), -1);
    assert.equal(compareVersions('garbage', '1.0.0'), 0);
});

test('formatting helpers', () => {
    assert.equal(parseAge('30d'), 30 * 86400e3);
    assert.equal(parseAge('2w'), 14 * 86400e3);
    assert.equal(parseAge('12h'), 12 * 3600e3);
    assert.equal(parseAge('soon'), null);
    assert.equal(formatFileSize(0), '0 Bytes');
    assert.equal(formatFileSize(1536), '1.5 KB');
    assert.equal(formatDuration(75), '1m15s');
    assert.equal(formatDuration(Infinity), '--');
});

test('classifyOutput separates fatal, ownership and plain errors', () => {
    const own = classifyOutput(['pg_restore: error: could not execute query: ERROR:  role "app_rw" does not exist']);
    assert.equal(own.ownership, true);
    assert.equal(own.fatal, false);
    assert.equal(own.errorLines.length, 1);

    const fatal = classifyOutput(['psql: error: connection to server failed: Connection refused']);
    assert.equal(fatal.fatal, true);

    const clean = classifyOutput(['pg_restore: creating TABLE "public.orders"']);
    assert.deepEqual(clean, { fatal: false, ownership: false, errorLines: [] });
});

test('docker helpers pick a pg_restore new enough for the dump', () => {
    assert.equal(choosePostgresMajor({ server: 15, tool: 16 }), 16);
    assert.equal(choosePostgresMajor({ server: 16, tool: null }), 16);
    assert.equal(choosePostgresMajor({ server: null, tool: null }), 17);
    assert.equal(choosePostgresMajor({ server: 9, tool: 9 }), 17);
    assert.equal(choosePostgresMajor({ server: 15, tool: 16 }, '14'), 14);
    assert.equal(imageFor(16), 'postgres:16-alpine');
    assert.equal(containerNameFor('Dev_Orders_2025_01_01'), 'db-restore-dev_orders_2025_01_01');
});

test('cleanup date parsing', () => {
    assert.equal(dateFromName('dev_orders_2025_01_31').toISOString(), '2025-01-31T00:00:00.000Z');
    assert.equal(dateFromName('orders'), null);
    assert.equal(parseDockerDate('2025-12-15 18:20:47 +0530 IST').toISOString(), '2025-12-15T12:50:47.000Z');
});

test('pgpass escaping', () => {
    assert.equal(escapePgpass('a:b\\c'), 'a\\:b\\\\c');
});

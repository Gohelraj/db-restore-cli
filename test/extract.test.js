const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const extract = require('../src/extract');
const { tmpDir, buildCustomHeader } = require('./helpers');

// Node 18's test runner reads results from the child's stdout and fails ("Unable to
// deserialize cloned data") when the code under test prints there.
console.log = () => {};

const SQL = '--\n-- PostgreSQL database dump\n--\n\n-- Dumped from database version 15.4\n-- Dumped by pg_dump version 16.2\n\nCREATE TABLE t (id int);\n';

test('detectContentType recognises gzip, custom, tar and sql', () => {
    assert.equal(extract.detectContentType(zlib.gzipSync('hello')), 'gzip');
    assert.equal(extract.detectContentType(buildCustomHeader()), 'custom');
    assert.equal(extract.detectContentType(Buffer.from(SQL)), 'sql');
    assert.equal(extract.detectContentType(Buffer.from([0, 1, 2, 3])), 'unknown');
    const tarHeader = Buffer.alloc(512);
    tarHeader.write('ustar', 257, 'latin1');
    assert.equal(extract.detectContentType(tarHeader), 'tar');
});

test('parseCustomDumpHeader reads versions for archive 1.15 and 1.14', () => {
    const v15 = extract.parseCustomDumpHeader(buildCustomHeader({ vmin: 15, server: '16.4', dump: '17.2', db: 'orders' }));
    assert.deepEqual(v15, { archiveVersion: '1.15.0', dbName: 'orders', serverVersion: '16.4', dumpVersion: '17.2' });

    const v14 = extract.parseCustomDumpHeader(buildCustomHeader({ vmin: 14, server: '14.9', dump: '15.1' }));
    assert.equal(v14.serverVersion, '14.9');
    assert.equal(v14.dumpVersion, '15.1');

    assert.equal(extract.parseCustomDumpHeader(Buffer.from('not a dump')), null);
});

test('parseSqlDumpVersions reads header comments', () => {
    assert.deepEqual(extract.parseSqlDumpVersions(SQL), { serverVersion: '15.4', dumpVersion: '16.2' });
    assert.deepEqual(extract.parseSqlDumpVersions('SELECT 1;'), { serverVersion: null, dumpVersion: null });
});

test('getDumpVersions returns major versions', () => {
    const dir = tmpDir();
    const custom = path.join(dir, 'a.dump');
    fs.writeFileSync(custom, buildCustomHeader({ server: '15.3', dump: '16.1' }));
    assert.deepEqual(extract.getDumpVersions({ path: custom, format: 'custom' }), { server: 15, tool: 16 });

    const sql = path.join(dir, 'a.sql');
    fs.writeFileSync(sql, SQL);
    assert.deepEqual(extract.getDumpVersions({ path: sql, format: 'sql' }), { server: 15, tool: 16 });
});

test('prepareDump passes plain files through', async () => {
    const dir = tmpDir();
    const sql = path.join(dir, 'svc.sql');
    fs.writeFileSync(sql, SQL);
    const dump = await extract.prepareDump(sql, path.join(dir, 'work'));
    assert.equal(dump.path, sql);
    assert.equal(dump.format, 'sql');

    const custom = path.join(dir, 'svc.backup');
    fs.writeFileSync(custom, buildCustomHeader());
    assert.equal((await extract.prepareDump(custom, path.join(dir, 'work'))).format, 'custom');
});

test('prepareDump decompresses .sql.gz with zlib', async () => {
    const dir = tmpDir();
    const gz = path.join(dir, 'svc.sql.gz');
    fs.writeFileSync(gz, zlib.gzipSync(SQL));
    const dump = await extract.prepareDump(gz, path.join(dir, 'work'));
    assert.equal(dump.format, 'sql');
    assert.equal(path.basename(dump.path), 'svc.sql');
    assert.equal(fs.readFileSync(dump.path, 'utf8'), SQL);
});

test('prepareDump detects gzip by content even without .gz extension', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'svc_backup');
    fs.writeFileSync(file, zlib.gzipSync(buildCustomHeader()));
    const dump = await extract.prepareDump(file, path.join(dir, 'work'));
    assert.equal(dump.format, 'custom');
});

const tar = extract.tarCommand();
const hasTar = spawnSync(tar, ['--version']).status === 0;

test('prepareDump extracts tar.gz archives and picks the dump', { skip: !hasTar && 'tar not installed' }, async () => {
    const dir = tmpDir();
    const src = path.join(dir, 'src');
    fs.mkdirSync(path.join(src, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(src, 'README.txt'), 'notes');
    fs.writeFileSync(path.join(src, 'nested', 'svc.dump'), buildCustomHeader());
    const archive = path.join(dir, 'svc_2025-01-01.tar.gz');
    const created = spawnSync(tar, ['-czf', archive, '-C', src, '.'], { encoding: 'utf8' });
    assert.equal(created.status, 0, created.stderr);

    const dump = await extract.prepareDump(archive, path.join(dir, 'work'));
    assert.equal(dump.format, 'custom');
    assert.equal(path.basename(dump.path), 'svc.dump');
});

test('findDumpInDirectory prefers .sql, then largest, and detects directory format', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'small.sql'), SQL);
    fs.writeFileSync(path.join(dir, 'big.sql'), SQL.repeat(10));
    fs.writeFileSync(path.join(dir, 'other.dump'), buildCustomHeader());
    assert.equal(path.basename(extract.findDumpInDirectory(dir).path), 'big.sql');

    const dirFormat = tmpDir();
    fs.mkdirSync(path.join(dirFormat, 'export'));
    fs.writeFileSync(path.join(dirFormat, 'export', 'toc.dat'), buildCustomHeader());
    fs.writeFileSync(path.join(dirFormat, 'export', '3001.dat.gz'), zlib.gzipSync('1\n'));
    const found = extract.findDumpInDirectory(dirFormat);
    assert.equal(found.format, 'directory');
    assert.equal(path.basename(found.path), 'export');

    assert.equal(extract.findDumpInDirectory(tmpDir()), null);
});

test('prepareDump rejects empty files', async () => {
    const dir = tmpDir();
    const empty = path.join(dir, 'empty.sql');
    fs.writeFileSync(empty, '');
    await assert.rejects(extract.prepareDump(empty, dir), /empty/);
});

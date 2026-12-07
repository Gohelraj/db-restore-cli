// Opt-in: DB_RESTORE_IT=1 PG_HOST=localhost PG_USER=postgres [PG_PASSWORD=...] node --test test/integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { PostgresClient } = require('../src/postgres');
const extract = require('../src/extract');
const { tmpDir } = require('./helpers');

// Keep stdout clean for Node 18's test runner (see extract.test.js).
console.log = () => {};

const enabled = process.env.DB_RESTORE_IT === '1';
const conn = {
    host: process.env.PG_HOST || 'localhost',
    port: Number(process.env.PG_PORT || 5432),
    user: process.env.PG_USER || 'postgres',
    password: process.env.PG_PASSWORD || process.env.PGPASSWORD || ''
};
const suffix = `${process.pid}`;
const SOURCE_DB = `dbr_it_source_${suffix}`;

function pgDump(args) {
    const env = { ...process.env, PGPASSWORD: conn.password };
    const res = spawnSync('pg_dump', ['-h', conn.host, '-p', String(conn.port), '-U', conn.user, ...args, SOURCE_DB], { env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
}

test('restore round-trips against a live server', { skip: !enabled && 'set DB_RESTORE_IT=1' }, async (t) => {
    const dir = tmpDir();
    const pg = new PostgresClient({ target: 'local', ...conn, logDir: path.join(dir, 'logs') });
    assert.ok(pg.isReady(), 'server not reachable');

    const created = [SOURCE_DB];
    t.after(() => created.forEach(db => pg.dropDatabase(db)));

    pg.createDatabase(SOURCE_DB);
    pg.query(`CREATE SCHEMA app;
        CREATE TABLE app.orders (id serial PRIMARY KEY, note text);
        INSERT INTO app.orders (note) SELECT 'row ' || g FROM generate_series(1, 500) g;
        CREATE VIEW app.recent AS SELECT * FROM app.orders WHERE id > 400;
        CREATE TABLE public.users (id int);`, { db: SOURCE_DB });

    const customFile = path.join(dir, 'svc.dump');
    pgDump(['-Fc', '-f', customFile]);
    const plainFile = path.join(dir, 'svc.sql');
    pgDump(['-Fp', '-f', plainFile]);
    const dirDump = path.join(dir, 'svc_dir');
    pgDump(['-Fd', '-f', dirDump]);
    const gzFile = path.join(dir, 'svc.sql.gz');
    fs.writeFileSync(gzFile, zlib.gzipSync(fs.readFileSync(plainFile)));

    const serverMajor = parseInt(pg.serverVersion(), 10);
    const header = extract.parseCustomDumpHeader(extract.readHeader(customFile));
    assert.equal(header.dbName, SOURCE_DB);
    assert.equal(parseInt(header.serverVersion, 10), serverMajor);
    assert.deepEqual(extract.getDumpVersions({ path: dirDump, format: 'directory' }).server, serverMajor);

    for (const [label, input] of [['custom', customFile], ['plain', plainFile], ['directory', dirDump], ['gzip', gzFile]]) {
        const target = `dbr_it_${label}_${suffix}`;
        created.push(target);
        const dump = await extract.prepareDump(input, path.join(dir, `work-${label}`));
        const { stats } = await pg.restore(dump, target);
        assert.equal(stats.tables, 2, label);
        assert.equal(stats.views, 1, label);
        assert.equal(pg.query('SELECT count(*) FROM app.orders', { db: target }), '500', label);
    }

    // Restoring a custom dump again into the same DB (mode "existing") must not duplicate rows.
    const again = `dbr_it_custom_${suffix}`;
    await pg.restore(await extract.prepareDump(customFile, path.join(dir, 'work-again')), again);
    assert.equal(pg.query('SELECT count(*) FROM app.orders', { db: again }), '500');
});

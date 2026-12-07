const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { runSync, runStreaming } = require('./exec');
const { quoteIdent, quoteLiteral } = require('./sql');
const { ProgressBar, StatusLine } = require('./ui');

const FATAL_PATTERNS = [
    /fatal.*authentication failed/i,
    /could not connect to server/i,
    /database ".*" does not exist/i,
    /invalid command/i,
    /syntax error at or near/i,
    /no such file or directory/i,
    /connection refused/i
];

const OWNERSHIP_PATTERNS = [
    /must be owner of/i,
    /permission denied for/i,
    /role ".*" does not exist/i,
    /must be member of role/i,
    /cannot drop owned by/i,
    /owner of database/i,
    /must be superuser/i
];

const RESTORE_FLAGS = ['--no-owner', '--no-privileges', '--no-security-labels', '--no-tablespaces'];

const FIX_OWNERSHIP_SQL = `
DO $$
DECLARE r record;
BEGIN
  BEGIN EXECUTE format('ALTER DATABASE %I OWNER TO CURRENT_USER', current_database());
  EXCEPTION WHEN others THEN RAISE NOTICE 'database: %', SQLERRM; END;
  FOR r IN SELECT nspname FROM pg_namespace
           WHERE nspname NOT IN ('information_schema', 'pg_catalog', 'public')
             AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp%' LOOP
    BEGIN EXECUTE format('ALTER SCHEMA %I OWNER TO CURRENT_USER', r.nspname);
    EXCEPTION WHEN others THEN RAISE NOTICE 'schema %: %', r.nspname, SQLERRM; END;
  END LOOP;
  BEGIN GRANT ALL ON SCHEMA public TO CURRENT_USER;
  EXCEPTION WHEN others THEN RAISE NOTICE 'public schema: %', SQLERRM; END;
  FOR r IN SELECT schemaname s, tablename n FROM pg_tables WHERE schemaname NOT IN ('information_schema', 'pg_catalog') LOOP
    BEGIN EXECUTE format('ALTER TABLE %I.%I OWNER TO CURRENT_USER', r.s, r.n);
    EXCEPTION WHEN others THEN RAISE NOTICE 'table %.%: %', r.s, r.n, SQLERRM; END;
  END LOOP;
  FOR r IN SELECT schemaname s, sequencename n FROM pg_sequences WHERE schemaname NOT IN ('information_schema', 'pg_catalog') LOOP
    BEGIN EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO CURRENT_USER', r.s, r.n);
    EXCEPTION WHEN others THEN NULL; END;
  END LOOP;
  FOR r IN SELECT schemaname s, viewname n FROM pg_views WHERE schemaname NOT IN ('information_schema', 'pg_catalog') LOOP
    BEGIN EXECUTE format('ALTER VIEW %I.%I OWNER TO CURRENT_USER', r.s, r.n);
    EXCEPTION WHEN others THEN RAISE NOTICE 'view %.%: %', r.s, r.n, SQLERRM; END;
  END LOOP;
  FOR r IN SELECT schemaname s, matviewname n FROM pg_matviews WHERE schemaname NOT IN ('information_schema', 'pg_catalog') LOOP
    BEGIN EXECUTE format('ALTER MATERIALIZED VIEW %I.%I OWNER TO CURRENT_USER', r.s, r.n);
    EXCEPTION WHEN others THEN RAISE NOTICE 'materialized view %.%: %', r.s, r.n, SQLERRM; END;
  END LOOP;
  FOR r IN SELECT n.nspname s, p.proname n, pg_get_function_identity_arguments(p.oid) a
           FROM pg_proc p JOIN pg_namespace n ON p.pronamespace = n.oid
           WHERE n.nspname NOT IN ('information_schema', 'pg_catalog', 'pg_toast') AND p.prokind = 'f' LOOP
    BEGIN EXECUTE format('ALTER FUNCTION %I.%I(%s) OWNER TO CURRENT_USER', r.s, r.n, r.a);
    EXCEPTION WHEN others THEN RAISE NOTICE 'function %.%: %', r.s, r.n, SQLERRM; END;
  END LOOP;
END $$;`;

function classifyOutput(lines) {
    const errorLines = lines.filter(l => /\b(ERROR|FATAL|error):/.test(l) || /^pg_restore: error/.test(l));
    return {
        fatal: lines.some(l => FATAL_PATTERNS.some(p => p.test(l))),
        ownership: lines.some(l => OWNERSHIP_PATTERNS.some(p => p.test(l))),
        errorLines
    };
}

class PostgresClient {
    /**
     * target 'local': {host, port, user, password}
     * target 'docker': {container, hostPort}
     */
    constructor(options) {
        this.target = options.target || 'local';
        this.options = options;
        this.logDir = options.logDir;
    }

    get connectionInfo() {
        if (this.target === 'docker') {
            return { host: '127.0.0.1', port: this.options.hostPort, user: 'postgres', password: '' };
        }
        const { host, port, user, password } = this.options;
        return { host, port, user, password };
    }

    env() {
        const env = { ...process.env };
        if (this.target === 'local' && this.options.password) env.PGPASSWORD = this.options.password;
        return env;
    }

    command(tool, args, { db, stdin = false } = {}) {
        const dbArgs = db ? ['-d', db] : [];
        if (this.target === 'docker') {
            return ['docker', ['exec', ...(stdin ? ['-i'] : []), this.options.container, tool, '-U', 'postgres', ...dbArgs, ...args]];
        }
        const { host, port, user } = this.options;
        return [tool, ['-h', String(host), '-p', String(port), '-U', String(user), ...dbArgs, ...args]];
    }

    psqlCommandLine(db) {
        const c = this.connectionInfo;
        return `psql -h ${c.host} -p ${c.port} -U ${c.user} -d ${db}`;
    }

    query(sql, { db = 'postgres', allowFail = false } = {}) {
        const [cmd, args] = this.command('psql', ['-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], { db });
        const res = runSync(cmd, args, { env: this.env(), allowFail });
        return allowFail ? res : res.stdout.trim();
    }

    isReady() {
        if (this.target === 'docker') {
            return runSync('docker', ['exec', this.options.container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { allowFail: true }).code === 0;
        }
        const { host, port } = this.options;
        return runSync('pg_isready', ['-h', String(host), '-p', String(port)], { env: this.env(), allowFail: true }).code === 0;
    }

    serverVersion() {
        return this.query('SHOW server_version');
    }

    databaseExists(name) {
        return this.query(`SELECT 1 FROM pg_database WHERE datname = ${quoteLiteral(name)}`) === '1';
    }

    createDatabase(name) {
        console.log(`🗄️  Creating database: ${name}...`);
        this.query(`CREATE DATABASE ${quoteIdent(name)}`);
        console.log('✅ Database created');
    }

    dropDatabase(name) {
        console.log(`🗑️  Dropping database: ${name}...`);
        this.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${quoteLiteral(name)} AND pid <> pg_backend_pid()`);
        this.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)}`);
        console.log('✅ Database dropped');
    }

    listDatabases() {
        const out = this.query("SELECT datname, pg_database_size(datname) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY datname");
        return out.split('\n').filter(Boolean).map(line => {
            const [name, size] = line.split('|');
            return { name, sizeBytes: Number(size) };
        });
    }

    prepareOwnership(db) {
        for (const sql of [`GRANT ALL PRIVILEGES ON DATABASE ${quoteIdent(db)} TO CURRENT_USER`, `ALTER DATABASE ${quoteIdent(db)} OWNER TO CURRENT_USER`]) {
            const res = this.query(sql, { allowFail: true });
            if (res.code !== 0) console.log(`ℹ️  ${sql}: ${res.stderr.split('\n')[0]}`);
        }
    }

    fixOwnership(db) {
        console.log('🔧 Applying ownership fixes...');
        const res = this.query(FIX_OWNERSHIP_SQL, { db, allowFail: true });
        if (res.code !== 0) console.warn(`⚠️  Ownership fixes incomplete: ${res.stderr.trim().split('\n')[0]}`);
        else console.log('✅ Ownership fixes applied');
    }

    openLog(db) {
        fs.mkdirSync(this.logDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const file = path.join(this.logDir, `restore-${db}-${stamp}.log`);
        return { file, stream: fs.createWriteStream(file, { flags: 'a' }) };
    }

    /**
     * Runs one restore attempt. dump.containerPath is used for docker targets.
     */
    async runRestore(dump, db, extraArgs, log, label) {
        const lines = [];
        const remember = (line) => {
            log.stream.write(`${line}\n`);
            if (lines.length < 20000) lines.push(line);
        };
        log.stream.write(`\n===== ${label} (${new Date().toISOString()}) =====\n`);

        let result;
        if (dump.format === 'custom' || dump.format === 'directory') {
            const file = dump.containerPath || dump.path;
            const [cmd, args] = this.command('pg_restore', ['--verbose', ...extraArgs, file], { db });
            const status = new StatusLine('⏳ pg_restore:');
            result = await runStreaming(cmd, args, {
                env: this.env(),
                onStdout: remember,
                onStderr: (line) => {
                    remember(line);
                    status.tick(line.replace(/^pg_restore:\s*/, ''));
                }
            });
            status.finish(`${result.code === 0 ? '✅' : '⚠️ '} pg_restore finished (exit code ${result.code}, ${status.count} log lines)`);
        } else {
            const total = fs.statSync(dump.path).size;
            const bar = new ProgressBar('⏳ Restoring SQL', total);
            const counter = new Transform({
                transform(chunk, _enc, cb) {
                    bar.update(chunk.length);
                    cb(null, chunk);
                }
            });
            const [cmd, args] = this.command('psql', ['-X', '-v', 'ON_ERROR_STOP=0', ...extraArgs, '-f', '-'], { db, stdin: true });
            result = await runStreaming(cmd, args, {
                env: this.env(),
                stdin: fs.createReadStream(dump.path).pipe(counter),
                onStdout: (line) => log.stream.write(`${line}\n`),
                onStderr: remember
            });
            bar.finish();
        }
        return { code: result.code, ...classifyOutput(lines) };
    }

    async alternativeRestore(dump, db, log) {
        const attempts = dump.format === 'sql' || dump.format === 'unknown'
            ? [['single transaction', ['--single-transaction']], ['quiet, no transaction', ['-q']]]
            : [['minimal flags', ['--no-owner', '--no-privileges']],
                ['data only', ['--data-only', '--no-owner', '--no-privileges']],
                ['schema then data', null]];

        for (const [label, args] of attempts) {
            console.log(`🔄 Trying alternative restore: ${label}...`);
            if (args) {
                const res = await this.runRestore(dump, db, args, log, `alternative: ${label}`);
                if (res.code === 0) return true;
            } else {
                const schema = await this.runRestore(dump, db, ['--schema-only', '--no-owner', '--no-privileges'], log, 'alternative: schema');
                const data = schema.code === 0 && await this.runRestore(dump, db, ['--data-only', '--no-owner', '--no-privileges'], log, 'alternative: data');
                if (data && data.code === 0) return true;
            }
        }
        return false;
    }

    inspect(db) {
        const sql = `SELECT
            (SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('information_schema', 'pg_catalog') AND table_type = 'BASE TABLE'),
            (SELECT count(*) FROM information_schema.sequences WHERE sequence_schema NOT IN ('information_schema', 'pg_catalog')),
            (SELECT count(*) FROM information_schema.views WHERE table_schema NOT IN ('information_schema', 'pg_catalog')),
            pg_size_pretty(pg_database_size(current_database()))`;
        const [tables, sequences, views, size] = this.query(sql, { db }).split('|');
        const top = this.query(`SELECT schemaname || '.' || relname, pg_size_pretty(pg_total_relation_size(relid))
            FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 5`, { db })
            .split('\n').filter(Boolean).map(l => l.split('|'));
        return { tables: Number(tables), sequences: Number(sequences), views: Number(views), size, top };
    }

    printInspection(stats) {
        console.log('\n📊 Restore verification:');
        console.log(`   Tables: ${stats.tables}   Sequences: ${stats.sequences}   Views: ${stats.views}   Size: ${stats.size}`);
        if (stats.top.length) {
            console.log('   Largest tables:');
            stats.top.forEach(([name, size]) => console.log(`   • ${name} (${size})`));
        }
    }

    /**
     * Full restore: run, fix ownership if needed, verify, and fall back to alternative
     * strategies only when nothing was restored (so data is never loaded twice).
     */
    async restore(dump, db) {
        const log = this.openLog(db);
        console.log(`📝 Full restore log: ${log.file}`);
        try {
            if (!this.databaseExists(db)) this.createDatabase(db);
            this.prepareOwnership(db);

            const flags = dump.format === 'sql' || dump.format === 'unknown' ? [] : ['--clean', '--if-exists', ...RESTORE_FLAGS];
            const result = await this.runRestore(dump, db, flags, log, 'restore');

            if (result.errorLines.length) {
                console.log(`\n⚠️  ${result.errorLines.length} error line(s) reported. First few:`);
                result.errorLines.slice(0, 8).forEach(l => console.log(`   ${l.slice(0, 200)}`));
            }
            if (result.fatal) {
                throw new Error(`Restore failed with a fatal error (see ${log.file}):\n${result.errorLines.slice(0, 5).join('\n')}`);
            }
            if (result.ownership || result.code !== 0) this.fixOwnership(db);

            let stats = this.inspect(db);
            if (stats.tables === 0) {
                console.log('\n⚠️  No tables found after restore; trying alternative strategies...');
                if (await this.alternativeRestore(dump, db, log)) this.fixOwnership(db);
                stats = this.inspect(db);
            }
            this.printInspection(stats);
            if (stats.tables === 0) {
                throw new Error(`Verification failed: no tables found in ${db}. Check ${log.file}`);
            }
            console.log(`\n✅ VERIFICATION PASSED: ${stats.tables} table(s) restored`);
            return { stats, logFile: log.file };
        } finally {
            log.stream.end();
        }
    }
}

module.exports = { PostgresClient, classifyOutput, FIX_OWNERSHIP_SQL };

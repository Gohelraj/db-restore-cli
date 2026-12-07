const fs = require('fs');
const path = require('path');
const CONFIG = require('../../config');
const ConfigManager = require('../config-manager');
const ui = require('../ui');
const naming = require('../naming');
const history = require('../history');
const docker = require('../docker');
const extract = require('../extract');
const PlatformUtils = require('../platform-utils');
const DBeaverManager = require('../dbeaver');
const { AWSService, listAwsProfiles } = require('../aws-service');
const { PostgresClient } = require('../postgres');
const { validateDatabaseName } = require('../sql');
const { formatDate, formatFileSize } = require('../format');
const { version } = require('../version');

class RestoreFlow {
    constructor(opts) {
        this.opts = { ...opts };
        this.plan = {};
        this.runDir = path.join(CONFIG.app.localTempDir, `run-${Date.now()}-${process.pid}`);
        this.downloadDir = path.join(CONFIG.app.localTempDir, 'downloads');
        this.downloadedFile = null;
        this.createdContainer = null;
        this.completed = false;
        this.cleanup = this.cleanup.bind(this);
    }

    cleanup() {
        fs.rmSync(this.runDir, { recursive: true, force: true });
        if (this.downloadedFile && this.completed) {
            fs.rmSync(this.downloadedFile, { force: true });
            fs.rmSync(`${this.downloadedFile}.json`, { force: true });
        } else if (this.downloadedFile) {
            console.log(`💾 Downloaded backup kept for a retry: ${this.downloadedFile}`);
        }
        if (this.createdContainer && !this.completed) {
            console.log(`\n🐳 Removing unfinished container ${this.createdContainer}`);
            docker.removeContainer(this.createdContainer);
        }
    }

    async run() {
        process.on('exit', this.cleanup);
        try {
            console.log(`🚀 Database Restore Manager v${version}`);
            console.log(`🖥️  Platform: ${PlatformUtils.platformName()}\n`);

            if (this.opts.repeatLast) this.applyRepeat(history.load()[0]);

            await this.chooseSource();
            if (this.plan.source === 'cleanup') return 'cleanup';

            await this.chooseTarget();
            if (this.plan.source === 'cloud') await this.chooseCloudBackup();
            else await this.chooseLocalFile();

            await this.chooseDatabase();
            await this.checkTargetDatabase();
            if (!await this.confirmSummary()) {
                console.log('❌ Operation cancelled');
                return null;
            }
            await this.execute();
            this.completed = true;
            return null;
        } finally {
            this.cleanup();
            process.removeListener('exit', this.cleanup);
        }
    }

    // ---------- selection steps ----------

    applyRepeat(entry) {
        if (!entry) throw new Error('No previous restore found in history');
        console.log(`🔁 Repeating: ${history.describe(entry)}`);
        const o = this.opts;
        o.source = o.source || entry.source;
        if (entry.source === 'cloud') {
            o.profile = o.profile || entry.profile;
            o.env = o.env || entry.env;
            o.service = o.service || entry.service;
            if (!o.latest && !o.backup) o.backup = entry.backupKey;
        } else {
            o.file = o.file || entry.localPath;
        }
        if (!o.db && !entry.generatedName) o.db = entry.database;
        if (!o.docker && entry.target === 'docker') o.docker = true;
        o.mode = o.mode || (entry.generatedName ? 'new' : entry.mode);
        this.repeatOf = entry;
    }

    async chooseSource() {
        if (this.opts.source) {
            this.plan.source = this.opts.source;
            return;
        }
        if (!ui.isInteractive()) throw new ui.NonInteractiveError('--env/--service (cloud) or --file (local)');

        const recent = history.load().slice(0, 5);
        const options = ['☁️  Cloud (AWS S3) - Restore from S3 backup storage', '📂 Local File - Restore from local dump file'];
        recent.forEach(e => options.push(`🔁 Repeat: ${history.describe(e)}`));
        options.push('🧹 Clean up previously restored databases');

        const choice = await ui.select(`📁 Database Restore v${version} - choose a source`, options);
        if (choice === 0) this.plan.source = 'cloud';
        else if (choice === 1) this.plan.source = 'local';
        else if (choice === options.length - 1) this.plan.source = 'cleanup';
        else {
            const entry = recent[choice - 2];
            let latest = false;
            if (entry.source === 'cloud') {
                latest = (await ui.select('🔁 Which backup?', [`Same backup (${entry.backupFile})`, `Latest backup for ${entry.service}`])) === 1;
            }
            this.opts.latest = latest;
            this.applyRepeat(entry);
            this.plan.source = entry.source;
        }
    }

    async chooseTarget() {
        let target = this.opts.docker ? 'docker' : null;
        if (!target && ui.isInteractive() && !this.repeatOf && docker.dockerAvailable()) {
            const choice = await ui.select('🎯 Where should the database be restored?', [
                `Configured PostgreSQL server (${CONFIG.postgres.host}:${CONFIG.postgres.port})`,
                '🐳 New throwaway Docker container (version matched to the dump, no local Postgres needed)'
            ]);
            target = choice === 1 ? 'docker' : 'local';
        }
        this.plan.target = target || 'local';

        if (this.plan.target === 'docker') {
            if (!docker.dockerAvailable()) throw new Error('Docker is not available (is Docker running?)');
            return;
        }
        try {
            PlatformUtils.validatePostgreSQLTools();
        } catch (error) {
            console.error(`❌ ${error.message}\n`);
            if (!await ui.confirm('Continue anyway?').catch(() => false)) throw new Error('PostgreSQL client tools are required');
        }
    }

    async chooseCloudBackup() {
        const o = this.opts;

        let profile = o.profile;
        if (!profile) {
            const profiles = listAwsProfiles();
            const list = profiles.length ? profiles : CONFIG.aws.profiles;
            if (list.length === 1) profile = list[0];
            else profile = list[await ui.select('🔧 AWS Profile Selection', list)];
        }

        const envs = Object.keys(CONFIG.environments);
        let env = o.env;
        if (!env) {
            const configured = envs.filter(e => CONFIG.environments[e]);
            if (!configured.length) throw new Error('No S3 buckets configured. Run: db-restore --config');
            env = configured[await ui.select('🌍 Environment Selection', configured.map(e => `${e.toUpperCase()} (${CONFIG.environments[e]})`))];
        }
        if (!envs.includes(env)) throw new Error(`Unknown environment "${env}". Expected one of: ${envs.join(', ')}`);

        const bucket = CONFIG.environments[env];
        const aws = new AWSService({ profile, region: CONFIG.aws.regions[env], bucket });
        console.log(`\n🔐 Connecting to s3://${bucket} with profile "${profile}"...`);
        await aws.initialize();

        let service = o.service;
        if (!service) {
            const services = await aws.listServices();
            service = services[await ui.select(`📋 Available Services in ${env.toUpperCase()}`, services)];
        }

        let backup;
        if (o.latest) {
            backup = await aws.getLatestBackup(service);
            console.log(`⭐ Latest backup: ${backup.filename} (${formatDate(backup.lastModified)}, ${backup.size})`);
        } else {
            const backups = await aws.listBackupFiles(service);
            if (!backups.length) throw new Error(`No backups found for service "${service}"`);
            if (o.backup) {
                backup = backups.find(b => b.key === o.backup || b.filename === o.backup);
                if (!backup) throw new Error(`Backup "${o.backup}" not found for service "${service}"`);
            } else {
                const labels = backups.map((b, i) => `${i === 0 ? '⭐ ' : ''}${b.filename} (${formatDate(b.lastModified)}, ${b.size})${i === 0 ? ' - latest' : ''}`);
                backup = backups[await ui.select(`📋 Backups for ${service}`, labels)];
            }
        }

        Object.assign(this.plan, { profile, env, bucket, service, backup, aws });
    }

    async chooseLocalFile() {
        let input = this.opts.file;
        if (!input) {
            console.log('\n📂 Supported: .sql, .sql.gz, .dump, .tar, .tar.gz, or a pg_dump directory');
            input = await ui.prompt('Enter path to dump file', { required: true, what: '--file' });
        }
        let resolved = input.trim().replace(/^(['"])(.*)\1$/, '$2');
        if (resolved.startsWith('~')) resolved = path.join(require('os').homedir(), resolved.slice(1));
        resolved = path.resolve(resolved);
        if (!fs.existsSync(resolved)) throw new Error(`File not found: ${resolved}`);
        const stats = fs.statSync(resolved);
        if (stats.isFile() && !stats.size) throw new Error('Dump file is empty');

        console.log(`✅ Selected: ${resolved}${stats.isFile() ? ` (${formatFileSize(stats.size)})` : ''}`);
        Object.assign(this.plan, {
            localPath: resolved,
            service: naming.getServiceFromFilename(path.basename(resolved)),
            localStats: stats
        });
    }

    generatedName() {
        return this.plan.source === 'cloud'
            ? naming.generateCloudDatabaseName(this.plan.env, this.plan.service, this.plan.backup.filename)
            : naming.generateLocalDatabaseName(path.basename(this.plan.localPath));
    }

    async chooseDatabase() {
        const o = this.opts;
        const docker = this.plan.target === 'docker';
        let dbName = o.db;
        let mode = docker ? 'new' : o.mode;
        let generated = false;

        if (!dbName && !mode && ui.isInteractive()) {
            const options = [
                `Create new database with generated name (${this.generatedName()})`,
                'Create new database with custom name'
            ];
            if (!docker) options.push('Restore into existing database (created if missing)', 'Replace existing database (drop and recreate)');
            const choice = await ui.select('🗄️  Database Configuration', options);
            mode = ['new', 'new', 'existing', 'replace'][choice];
            if (choice === 0) {
                dbName = this.generatedName();
                generated = true;
            } else {
                dbName = await ui.prompt(`\nEnter database name${choice === 3 ? ' to replace' : ''}`, { required: true });
            }
        }
        mode = mode || 'new';
        if (!dbName && mode !== 'new') {
            dbName = await ui.prompt('\nEnter database name', { required: true, what: '--db (required with --mode existing/replace)' });
        }
        if (!dbName) {
            dbName = this.generatedName();
            generated = true;
        }

        const invalid = validateDatabaseName(dbName);
        if (invalid) throw new Error(`Invalid database name "${dbName}": ${invalid}`);
        Object.assign(this.plan, { dbName, mode, generated });
        console.log(`\n🗄️  Target database: ${dbName} (${mode})`);
    }

    async checkTargetDatabase() {
        const plan = this.plan;
        if (plan.target === 'docker') {
            plan.containerName = docker.containerNameFor(plan.dbName);
            if (docker.containerExists(plan.containerName)) {
                console.log(`⚠️  Container ${plan.containerName} already exists`);
                await this.guardDestructive(`remove container ${plan.containerName} and recreate it`);
                plan.replaceContainer = true;
            }
            return;
        }

        plan.pg = new PostgresClient({ target: 'local', ...CONFIG.postgres, logDir: path.join(ConfigManager.getConfigDir(), 'logs') });
        console.log('\n🔍 Checking PostgreSQL connection...');
        if (!plan.pg.isReady()) {
            throw new Error(`PostgreSQL is not running or not accessible at ${CONFIG.postgres.host}:${CONFIG.postgres.port}`);
        }
        console.log(`✅ PostgreSQL ${plan.pg.serverVersion()} is running`);

        const exists = plan.pg.databaseExists(plan.dbName);
        plan.exists = exists;
        if (plan.mode === 'new' && exists) {
            console.log(`⚠️  Database '${plan.dbName}' already exists`);
            if (!ui.isInteractive() && !this.opts.yes) throw new Error(`Database '${plan.dbName}' already exists (use --mode replace or a different --db)`);
            if (!this.opts.yes && !await ui.confirm('Drop and recreate it?')) throw new Error('Operation cancelled');
            plan.mode = 'replace';
        }
        if (plan.mode === 'replace' && exists) {
            await this.guardDestructive(`DROP database '${plan.dbName}' on ${CONFIG.postgres.host}:${CONFIG.postgres.port}`);
        }
    }

    // Typed confirmation for destructive operations on anything that looks like production.
    async guardDestructive(action) {
        const plan = this.plan;
        const prodLike = naming.isProdLike({ env: plan.env, dbName: plan.dbName, host: CONFIG.postgres.host, target: plan.target });
        if (!prodLike) return;
        console.log(`\n🛑 PROD-LIKE TARGET: about to ${action}.`);
        if (!ui.isInteractive()) {
            if (this.opts.confirm === plan.dbName) return;
            throw new Error(`Refusing to ${action} non-interactively without --confirm ${plan.dbName}`);
        }
        const typed = await ui.prompt(`Type the database name (${plan.dbName}) to confirm`);
        if (typed !== plan.dbName) throw new Error('Confirmation did not match; operation cancelled');
        plan.prodConfirmed = true;
    }

    async confirmSummary() {
        const p = this.plan;
        console.log('\n📋 Restore Summary');
        console.log('==================');
        if (p.source === 'cloud') {
            console.log(`AWS Profile:    ${p.profile}`);
            console.log(`Environment:    ${p.env.toUpperCase()} (s3://${p.bucket})`);
            console.log(`Service:        ${p.service}`);
            console.log(`Backup:         ${p.backup.filename} (${formatDate(p.backup.lastModified)}, ${p.backup.size})`);
        } else {
            console.log(`Local file:     ${p.localPath}`);
        }
        console.log(`Target:         ${p.target === 'docker' ? `Docker container ${p.containerName}` : `${CONFIG.postgres.host}:${CONFIG.postgres.port}`}`);
        console.log(`Database:       ${p.dbName}`);
        console.log(`Action:         ${{ new: 'Create new database', existing: 'Restore into existing database', replace: 'Drop and recreate database' }[p.mode]}`);
        if (p.mode === 'replace' && p.exists) console.log('⚠️  The existing database will be dropped');

        if (this.opts.yes || p.prodConfirmed) return true;
        return ui.confirm('\nProceed with restore?');
    }

    // ---------- execution ----------

    async obtainDump() {
        let input;
        if (this.plan.source === 'cloud') {
            console.log('\n☁️  Downloading backup...');
            input = await this.plan.aws.downloadBackup(this.plan.backup.key, this.downloadDir);
            this.downloadedFile = input;
        } else {
            input = this.plan.localPath;
        }
        console.log('\n📦 Analyzing backup...');
        const dump = await extract.prepareDump(input, this.runDir);
        console.log(`✅ Using ${extract.describeDump(dump)}`);
        return dump;
    }

    async startDocker(dump) {
        const plan = this.plan;
        const versions = extract.getDumpVersions(dump);
        const major = docker.choosePostgresMajor(versions, this.opts.pgVersion);
        if (versions.server || versions.tool) {
            console.log(`🔍 Dump created from PostgreSQL ${versions.server || '?'} with pg_dump ${versions.tool || '?'} → using postgres:${major}`);
        }
        if (plan.replaceContainer) docker.removeContainer(plan.containerName);

        const port = await docker.startContainer({ name: plan.containerName, image: docker.imageFor(major), dbName: plan.dbName });
        this.createdContainer = plan.containerName;
        await docker.waitUntilReady(plan.containerName);
        plan.pg = new PostgresClient({ target: 'docker', container: plan.containerName, hostPort: port, logDir: path.join(ConfigManager.getConfigDir(), 'logs') });
        plan.hostPort = port;
        if (dump.format !== 'sql' && dump.format !== 'unknown') {
            dump.containerPath = docker.copyIntoContainer(plan.containerName, dump.path);
        }
    }

    async execute() {
        const plan = this.plan;
        console.log('\n🔄 Starting restore');
        console.log('===================');

        const dump = await this.obtainDump();

        if (plan.target === 'docker') {
            await this.startDocker(dump);
        } else if (plan.mode === 'replace' && plan.pg.databaseExists(plan.dbName)) {
            plan.pg.dropDatabase(plan.dbName);
        }

        try {
            await plan.pg.restore(dump, plan.dbName);
        } catch (error) {
            console.log('\n🔧 Troubleshooting suggestions:');
            console.log('1. Check that PostgreSQL is accepting connections and the user has CREATE privileges');
            console.log('2. Check the restore log mentioned above for the first ERROR');
            console.log('3. Ensure the dump is not corrupted and your pg_restore is at least as new as the pg_dump that created it');
            if (plan.target === 'local') console.log('4. Try --docker to restore into a version-matched container');
            throw error;
        } finally {
            if (plan.target === 'docker') docker.removeDumpFromContainer(plan.containerName);
        }

        const dbeaverId = await this.integrateDbeaver();
        this.recordHistory(dbeaverId);
        this.printFinalSummary(dbeaverId);
    }

    async integrateDbeaver() {
        const plan = this.plan;
        if (this.opts.dbeaver === false) return null;
        console.log('\n🔗 DBeaver Integration');
        const dbeaver = new DBeaverManager();
        if (!dbeaver.detect()) {
            console.log('ℹ️  DBeaver workspace not found; skipping');
            return null;
        }

        const conn = plan.pg.connectionInfo;
        const isUbuntu = PlatformUtils.isUbuntu();
        let folderName = this.opts.dbeaverFolder || naming.getDbeaverFolderName({ sourceType: plan.source, env: plan.env, isUbuntu });

        if (this.opts.dbeaver === undefined && ui.isInteractive()) {
            const choice = await ui.select('🔗 Add a DBeaver connection?', [
                `Yes, in folder "${folderName}" (recommended)`,
                'Yes, choose a folder',
                'Skip'
            ]);
            if (choice === 2) return null;
            if (choice === 1) {
                const folders = dbeaver.listFolders();
                const options = [...folders, 'Create new folder'];
                const idx = await ui.select('📁 DBeaver folder', options);
                folderName = idx === folders.length ? (await ui.prompt('New folder name', { defaultValue: folderName })) : folders[idx];
            }
        }

        try {
            const { id, passwordSaved, warning } = dbeaver.addConnection({
                dbName: plan.dbName,
                folderName,
                connectionName: naming.generateConnectionName({
                    dbName: plan.dbName,
                    sourceType: plan.source,
                    env: plan.env,
                    backupFilename: plan.backup ? plan.backup.filename : path.basename(plan.localPath || ''),
                    isUbuntu,
                    target: plan.target
                }),
                host: conn.host,
                port: conn.port,
                user: conn.user,
                password: conn.password,
                savePassword: this.opts.dbeaverPassword !== false
            });
            console.log(`✅ DBeaver connection added to folder "${folderName}" (refresh DBeaver with F5 or restart it)`);
            if (passwordSaved) console.log('🔐 Password saved in DBeaver\'s encrypted credentials store');
            else if (warning) console.warn(`⚠️  ${warning}; DBeaver will ask for it`);
            else if (conn.password) console.log('🔐 Password not saved (--no-dbeaver-password); DBeaver will ask for it');
            return id;
        } catch (error) {
            console.warn(`⚠️  DBeaver integration failed: ${error.message}`);
            console.log(`   Add manually: PostgreSQL, host ${conn.host}, port ${conn.port}, database ${plan.dbName}, user ${conn.user}`);
            return null;
        }
    }

    recordHistory(dbeaverConnectionId) {
        const p = this.plan;
        const conn = p.pg.connectionInfo;
        history.add({
            source: p.source,
            profile: p.profile,
            env: p.env,
            bucket: p.bucket,
            service: p.service,
            backupKey: p.backup ? p.backup.key : undefined,
            backupFile: p.backup ? p.backup.filename : undefined,
            localPath: p.localPath,
            database: p.dbName,
            generatedName: p.generated,
            mode: p.mode,
            target: p.target,
            container: p.target === 'docker' ? p.containerName : undefined,
            host: conn.host,
            port: conn.port,
            dbeaverConnectionId
        });
    }

    printFinalSummary(dbeaverId) {
        const p = this.plan;
        console.log('\n🎉 Database restore completed successfully!');
        console.log('===========================================');
        console.log(`Database:   ${p.dbName}`);
        console.log(`Connect:    ${p.pg.psqlCommandLine(p.dbName)}`);
        if (p.target === 'docker') {
            console.log(`Container:  ${p.containerName} (stop: docker stop ${p.containerName}, remove: db-restore cleanup)`);
        }
        if (dbeaverId) console.log('DBeaver:    connection added');
        console.log('\n💡 Remove old restores with: db-restore cleanup');
    }
}

module.exports = RestoreFlow;

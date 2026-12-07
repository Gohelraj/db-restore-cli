const fs = require('fs');
const path = require('path');
const os = require('os');
const ui = require('./ui');
const secrets = require('./secrets');

const CONFIG_DIR = process.env.DB_RESTORE_HOME || path.join(os.homedir(), '.db-restore');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const DEFAULTS = {
    S3_BUCKET_DEV: '',
    S3_BUCKET_STAGE: '',
    S3_BUCKET_PROD: '',
    AWS_REGION_DEV: 'ap-south-1',
    AWS_REGION_STAGE: 'eu-south-1',
    AWS_REGION_PROD: 'eu-south-1',
    AWS_PROFILES: 'dev,stage,prod,default',
    PG_USER: 'postgres',
    PG_HOST: 'localhost',
    PG_PORT: '5432'
};

const SECTIONS = [
    { title: '📦 S3 Bucket Configuration', keys: [['S3_BUCKET_DEV', 'S3 Bucket (Dev)'], ['S3_BUCKET_STAGE', 'S3 Bucket (Stage)'], ['S3_BUCKET_PROD', 'S3 Bucket (Prod)']] },
    { title: '☁️  AWS Configuration', keys: [['AWS_REGION_DEV', 'AWS Region (Dev)'], ['AWS_REGION_STAGE', 'AWS Region (Stage)'], ['AWS_REGION_PROD', 'AWS Region (Prod)'], ['AWS_PROFILES', 'AWS Profiles (comma-separated)']] },
    { title: '🐘 PostgreSQL Configuration', keys: [['PG_USER', 'PostgreSQL User'], ['PG_HOST', 'PostgreSQL Host'], ['PG_PORT', 'PostgreSQL Port']] }
];

class ConfigManager {
    constructor() {
        this.config = {};
    }

    configExists() {
        return fs.existsSync(CONFIG_FILE);
    }

    load() {
        if (!this.configExists()) return false;
        try {
            this.config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            return true;
        } catch (error) {
            console.error(`⚠️  Error reading config: ${error.message}`);
            return false;
        }
    }

    save() {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), { mode: 0o600 });
        if (process.platform !== 'win32') fs.chmodSync(CONFIG_FILE, 0o600);
    }

    get(key) {
        return this.config[key] ?? DEFAULTS[key] ?? '';
    }

    connection() {
        return { user: this.get('PG_USER'), host: this.get('PG_HOST'), port: this.get('PG_PORT') };
    }

    // Moves a plaintext PG_PASSWORD left by older versions into the OS secret store.
    migratePlaintextPassword() {
        if (!this.config.PG_PASSWORD) return;
        try {
            const stored = secrets.storePassword(this.connection(), this.config.PG_PASSWORD);
            delete this.config.PG_PASSWORD;
            Object.assign(this.config, stored);
            this.save();
            console.log(`🔐 Moved PostgreSQL password out of ${CONFIG_FILE} into ${secrets.describeStore(stored.PG_PASSWORD_STORE)}`);
        } catch (error) {
            console.warn(`⚠️  Could not move password to a secure store (${error.message}); it remains in ${CONFIG_FILE}`);
        }
    }

    applyToEnv() {
        const merged = { ...DEFAULTS, ...this.config };
        for (const [key, value] of Object.entries(merged)) {
            if (key.startsWith('PG_PASSWORD')) continue;
            if (!process.env[key] && value) process.env[key] = value;
        }
        if (!process.env.PG_PASSWORD) {
            const password = this.config.PG_PASSWORD || secrets.loadPassword(this.connection(), this.config);
            if (password) process.env.PG_PASSWORD = password;
        }
    }

    async runSetup() {
        console.clear();
        console.log('╔════════════════════════════════════════════════════════════╗');
        console.log('║           🔧 Database Restore CLI - Configuration          ║');
        console.log('╚════════════════════════════════════════════════════════════╝\n');
        console.log('Press Enter to keep the value shown in brackets.\n');

        this.load();

        for (const section of SECTIONS) {
            console.log(`\n${section.title}\n`);
            for (const [key, label] of section.keys) {
                this.config[key] = await ui.prompt(label, { defaultValue: this.get(key) });
            }
        }

        const hasExisting = Boolean(this.config.PG_PASSWORD_STORE && this.config.PG_PASSWORD_STORE !== 'none') || Boolean(this.config.PG_PASSWORD);
        const password = await ui.promptHidden('PostgreSQL Password (leave empty for trust auth / ~/.pgpass)', { hasExisting });
        if (password) {
            delete this.config.PG_PASSWORD;
            delete this.config.PG_PASSWORD_DPAPI;
            Object.assign(this.config, secrets.storePassword(this.connection(), password));
        } else if (this.config.PG_PASSWORD) {
            this.migratePlaintextPassword();
        }

        this.save();

        console.log('\n─────────────────────────────────────────────────────────────');
        console.log(`\n✅ Configuration saved to: ${CONFIG_FILE}`);
        console.log(`🔐 Password storage: ${secrets.describeStore(this.config.PG_PASSWORD_STORE)}`);
        console.log('💡 Run with --config to modify settings anytime.\n');
    }

    static getConfigDir() {
        return CONFIG_DIR;
    }
}

module.exports = ConfigManager;

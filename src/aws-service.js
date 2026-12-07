const fs = require('fs');
const os = require('os');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawnSync } = require('child_process');
const { S3Client, ListObjectsV2Command, GetObjectCommand, HeadObjectCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const { fromSSO } = require('@aws-sdk/credential-provider-sso');
const { fromIni } = require('@aws-sdk/credential-provider-ini');
const { ProgressBar } = require('./ui');
const { formatFileSize } = require('./format');

const BACKUP_EXTENSIONS = ['.tar.gz', '.tgz', '.tar', '.sql.gz', '.sql', '.dump', '.dump.gz', '.backup'];
const MAX_DOWNLOAD_ATTEMPTS = 3;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function listAwsProfiles() {
    const awsDir = path.join(os.homedir(), '.aws');
    const profiles = new Set();
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    for (const m of read(path.join(awsDir, 'config')).matchAll(/^\[(?:profile )?([^\]]+)\]/gm)) {
        if (!m[1].startsWith('sso-session')) profiles.add(m[1].trim());
    }
    for (const m of read(path.join(awsDir, 'credentials')).matchAll(/^\[([^\]]+)\]/gm)) profiles.add(m[1].trim());
    return [...profiles];
}

function isProfileSSO(profile) {
    const configPath = path.join(os.homedir(), '.aws', 'config');
    if (!fs.existsSync(configPath)) return false;
    const header = profile === 'default' ? '\\[(?:profile )?default\\]' : `\\[profile ${escapeRegex(profile)}\\]`;
    const match = fs.readFileSync(configPath, 'utf8').match(new RegExp(`${header}([\\s\\S]*?)(?=\\n\\[|$)`, 'i'));
    return Boolean(match && /sso_start_url|sso_session/.test(match[1]));
}

class AWSService {
    constructor({ profile, region, bucket }) {
        this.profile = profile;
        this.region = region;
        this.bucket = bucket;
        this.s3 = null;
    }

    triggerSSOLogin() {
        console.log(`\n🔐 SSO session expired or not found for profile "${this.profile}"`);
        console.log('🌐 Opening browser for SSO authentication...\n');
        const result = spawnSync('aws', ['sso', 'login', '--profile', this.profile], { stdio: 'inherit' });
        if (result.error) throw new Error(`SSO login failed: ${result.error.message} (is the AWS CLI installed?)`);
        if (result.status !== 0) throw new Error(`SSO login failed with exit code ${result.status}`);
        console.log(`\n✅ SSO login successful for profile "${this.profile}"`);
    }

    async resolveCredentials() {
        const profile = this.profile;
        try {
            const credentials = fromSSO({ profile });
            await credentials();
            return credentials;
        } catch (ssoError) {
            if (isProfileSSO(profile)) {
                this.triggerSSOLogin();
                const credentials = fromSSO({ profile });
                try {
                    await credentials();
                } catch (retryError) {
                    throw new Error(`SSO authentication failed after login attempt: ${retryError.message}`);
                }
                return credentials;
            }
            try {
                const credentials = fromIni({ profile });
                await credentials();
                return credentials;
            } catch (iniError) {
                throw new Error(`Failed to load AWS credentials for profile "${profile}". Ensure it exists in ~/.aws/credentials or ~/.aws/config`);
            }
        }
    }

    async initialize() {
        if (!this.region) throw new Error('No AWS region configured for this environment');
        if (!this.bucket) throw new Error('No S3 bucket configured for this environment (run with --config)');
        this.s3 = new S3Client({ region: this.region, credentials: await this.resolveCredentials() });
        await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
    }

    async listAll(params) {
        const prefixes = [];
        const contents = [];
        let ContinuationToken;
        do {
            const res = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, ...params, ContinuationToken }));
            prefixes.push(...(res.CommonPrefixes || []));
            contents.push(...(res.Contents || []));
            ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
        } while (ContinuationToken);
        return { prefixes, contents };
    }

    async listServices() {
        const { prefixes } = await this.listAll({ Delimiter: '/', Prefix: '' });
        return prefixes.map(p => p.Prefix.replace(/\/$/, '')).sort();
    }

    async listBackupFiles(serviceName) {
        const { contents } = await this.listAll({ Prefix: `${serviceName}/` });
        return contents
            .filter(o => BACKUP_EXTENSIONS.some(ext => o.Key.toLowerCase().endsWith(ext)))
            .map(o => ({
                key: o.Key,
                filename: path.basename(o.Key),
                lastModified: o.LastModified,
                bytes: o.Size,
                size: formatFileSize(o.Size)
            }))
            .sort((a, b) => new Date(b.lastModified) - new Date(a.lastModified));
    }

    async getLatestBackup(serviceName) {
        const files = await this.listBackupFiles(serviceName);
        if (!files.length) throw new Error(`No backups found for service "${serviceName}" in s3://${this.bucket}`);
        return files[0];
    }

    /**
     * Streams an object to disk. Partial downloads are kept as <file>.part and resumed
     * (with an ETag check) on retry or on the next run.
     */
    async downloadBackup(key, destDir) {
        fs.mkdirSync(destDir, { recursive: true });
        const local = path.join(destDir, path.basename(key));
        const part = `${local}.part`;
        const metaFile = `${part}.json`;

        const head = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
        const total = head.ContentLength;
        const etag = head.ETag;

        // A completed download is kept after a failed restore so a retry does not re-download it.
        const doneMetaFile = `${local}.json`;
        try {
            const done = JSON.parse(fs.readFileSync(doneMetaFile, 'utf8'));
            if (done.etag === etag && done.key === key && fs.statSync(local).size === total) {
                console.log(`♻️  Reusing previously downloaded ${path.basename(key)} (${formatFileSize(total)})`);
                return local;
            }
        } catch { /* nothing reusable */ }

        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* no previous partial download */ }
        if (!meta || meta.etag !== etag || meta.key !== key) {
            fs.rmSync(part, { force: true });
            fs.writeFileSync(metaFile, JSON.stringify({ key, etag, total }));
        }

        for (let attempt = 1; ; attempt++) {
            let offset = fs.existsSync(part) ? fs.statSync(part).size : 0;
            if (offset > total) {
                fs.rmSync(part, { force: true });
                offset = 0;
            }
            if (offset === total) break;
            if (attempt > MAX_DOWNLOAD_ATTEMPTS) {
                throw new Error(`Download incomplete after ${MAX_DOWNLOAD_ATTEMPTS} attempts. Partial file kept; rerun to resume.`);
            }
            if (offset > 0) console.log(`↪️  Resuming download at ${formatFileSize(offset)} of ${formatFileSize(total)}`);

            const bar = new ProgressBar('⬇️  Downloading', total, offset);
            try {
                const res = await this.s3.send(new GetObjectCommand({
                    Bucket: this.bucket,
                    Key: key,
                    IfMatch: etag,
                    Range: offset > 0 ? `bytes=${offset}-` : undefined
                }));
                const counter = new Transform({
                    transform(chunk, _enc, cb) {
                        bar.update(chunk.length);
                        cb(null, chunk);
                    }
                });
                await pipeline(res.Body, counter, fs.createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' }));
                bar.finish();
            } catch (error) {
                bar.finish();
                if (error.name === 'PreconditionFailed' || error.$metadata?.httpStatusCode === 412) {
                    throw new Error('Backup changed in S3 during download; please retry');
                }
                if (attempt >= MAX_DOWNLOAD_ATTEMPTS) {
                    throw new Error(`Download failed after ${attempt} attempts: ${error.message}. Partial file kept; rerun to resume.`);
                }
                console.warn(`⚠️  Download interrupted (${error.message}); retrying (${attempt}/${MAX_DOWNLOAD_ATTEMPTS - 1})...`);
            }
        }

        if (!fs.existsSync(part)) fs.writeFileSync(part, '');
        fs.renameSync(part, local);
        fs.rmSync(metaFile, { force: true });
        fs.writeFileSync(doneMetaFile, JSON.stringify({ key, etag, total }));
        console.log(`✅ Downloaded ${path.basename(key)} (${formatFileSize(total)})`);
        return local;
    }
}

module.exports = { AWSService, listAwsProfiles, isProfileSSO };

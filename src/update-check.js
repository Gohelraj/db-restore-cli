const fs = require('fs');
const path = require('path');
const https = require('https');
const ConfigManager = require('./config-manager');
const { version, REPO, compareVersions } = require('./version');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function cacheFile() {
    return path.join(ConfigManager.getConfigDir(), 'update-check.json');
}

function fetchLatestRelease(timeoutMs) {
    return new Promise((resolve) => {
        const req = https.get({
            hostname: 'api.github.com',
            path: `/repos/${REPO}/releases/latest`,
            headers: { 'User-Agent': `db-restore-cli/${version}`, Accept: 'application/vnd.github+json' },
            timeout: timeoutMs
        }, (res) => {
            let body = '';
            res.on('data', c => { body += c; });
            res.on('end', () => {
                try {
                    const json = JSON.parse(body);
                    resolve(res.statusCode === 200 && json.tag_name ? { latest: json.tag_name, url: json.html_url } : null);
                } catch {
                    resolve(null);
                }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
    });
}

/**
 * Resolves to {latest, url} when a newer release exists, otherwise null. Never throws.
 */
async function checkForUpdate({ timeoutMs = 2500 } = {}) {
    if (process.env.DB_RESTORE_NO_UPDATE_CHECK) return null;
    try {
        let info = null;
        try {
            const cached = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
            if (Date.now() - cached.checkedAt < CACHE_TTL_MS) info = cached;
        } catch { /* no cache yet */ }

        if (!info) {
            const fetched = await fetchLatestRelease(timeoutMs);
            if (!fetched) return null;
            info = { ...fetched, checkedAt: Date.now() };
            fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
            fs.writeFileSync(cacheFile(), JSON.stringify(info));
        }
        return compareVersions(info.latest, version) > 0 ? { latest: info.latest, url: info.url } : null;
    } catch {
        return null;
    }
}

function printUpdateNotice(update) {
    if (!update) return;
    console.log(`\n⬆️  Update available: ${version} → ${update.latest.replace(/^v/, '')}`);
    console.log(`   ${update.url}`);
}

module.exports = { checkForUpdate, printUpdateNotice };

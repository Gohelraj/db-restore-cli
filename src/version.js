const { version, repository } = require('../package.json');

const REPO = (repository && repository.url || '').replace(/^.*github\.com[/:]/, '').replace(/\.git$/, '') || 'Gohelraj/db-restore-cli';

function parseVersion(v) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return 0;
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
}

module.exports = { version, REPO, parseVersion, compareVersions };

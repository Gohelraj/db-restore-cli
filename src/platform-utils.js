const path = require('path');
const fs = require('fs');
const os = require('os');
const { commandExists } = require('./exec');

let ubuntuCache;

class PlatformUtils {
    static isWindows() {
        return process.platform === 'win32';
    }

    static isLinux() {
        return process.platform === 'linux';
    }

    static isMacOS() {
        return process.platform === 'darwin';
    }

    static platformName() {
        return this.isWindows() ? 'Windows' : this.isLinux() ? 'Linux' : 'macOS';
    }

    static isUbuntu() {
        if (ubuntuCache === undefined) {
            try {
                ubuntuCache = this.isLinux() && fs.readFileSync('/etc/os-release', 'utf8').toLowerCase().includes('ubuntu');
            } catch {
                ubuntuCache = false;
            }
        }
        return ubuntuCache;
    }

    static detectDbeaverInstallationType() {
        if (!this.isLinux()) return null;
        const home = os.homedir();
        const types = [];
        if (fs.existsSync(path.join(home, 'snap', 'dbeaver-ce'))) types.push('snap');
        if (fs.existsSync(path.join(home, '.var', 'app', 'io.dbeaver.DBeaverCommunity'))) types.push('flatpak');
        if (fs.existsSync('/usr/share/dbeaver') || fs.existsSync('/opt/dbeaver')) types.push('system');
        if (fs.existsSync(path.join(home, 'dbeaver'))) types.push('manual');
        return types.length ? types : ['unknown'];
    }

    static validatePostgreSQLTools() {
        const missing = ['psql', 'pg_restore', 'pg_isready'].filter(tool => !commandExists(tool));
        if (!missing.length) return;

        let installMsg;
        if (this.isWindows()) installMsg = 'Install PostgreSQL and add its bin folder to PATH: https://www.postgresql.org/download/windows/';
        else if (this.isLinux()) installMsg = 'Install postgresql-client: sudo apt-get install postgresql-client (Debian/Ubuntu) or sudo yum install postgresql (RHEL/CentOS)';
        else installMsg = 'Install PostgreSQL client tools: brew install libpq && brew link --force libpq';

        throw new Error(`Missing PostgreSQL tools on ${this.platformName()}: ${missing.join(', ')}.\n${installMsg}\n💡 Or use --docker to restore into a container without local tools.`);
    }
}

module.exports = PlatformUtils;

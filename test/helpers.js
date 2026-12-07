const fs = require('fs');
const os = require('os');
const path = require('path');

function tmpDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'db-restore-test-'));
}

// Builds a pg_dump custom-format header as written by WriteHead() in pg_backup_archiver.c.
function buildCustomHeader({ vmaj = 1, vmin = 15, vrev = 0, intSize = 4, db = 'appdb', server = '16.4', dump = '16.9' } = {}) {
    const int = (n) => {
        const b = Buffer.alloc(1 + intSize);
        b[0] = n < 0 ? 1 : 0;
        let v = Math.abs(n);
        for (let i = 0; i < intSize; i++) {
            b[1 + i] = v & 0xff;
            v = Math.floor(v / 256);
        }
        return b;
    };
    const str = (s) => Buffer.concat([int(Buffer.byteLength(s)), Buffer.from(s)]);
    const parts = [Buffer.from('PGDMP'), Buffer.from([vmaj, vmin, vrev, intSize, 8, 1])];
    if (vmin >= 15) parts.push(Buffer.from([0]));
    else parts.push(int(-1));
    for (let i = 0; i < 7; i++) parts.push(int(i + 1));
    parts.push(str(db), str(server), str(dump));
    parts.push(Buffer.alloc(64));
    return Buffer.concat(parts);
}

module.exports = { tmpDir, buildCustomHeader };

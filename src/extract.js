const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { runSync } = require('./exec');
const { ProgressBar } = require('./ui');
const { formatFileSize } = require('./format');

const HEADER_BYTES = 4096;

function readHeader(filePath, bytes = HEADER_BYTES) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const buffer = Buffer.alloc(bytes);
        const read = fs.readSync(fd, buffer, 0, bytes, 0);
        return buffer.subarray(0, read);
    } finally {
        fs.closeSync(fd);
    }
}

function isTarHeader(buf) {
    return buf.length >= 262 && buf.toString('latin1', 257, 262) === 'ustar';
}

function looksLikeSql(text) {
    return /^\s*(--|\/\*|SET |CREATE |INSERT |BEGIN;|SELECT |\\connect|COPY )/m.test(text);
}

function detectContentType(buf) {
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return 'gzip';
    if (buf.length >= 5 && buf.toString('latin1', 0, 5) === 'PGDMP') return 'custom';
    if (isTarHeader(buf)) return 'tar';
    if (looksLikeSql(buf.toString('utf8'))) return 'sql';
    return 'unknown';
}

// Mirrors ReadHead() in pg_dump's pg_backup_archiver.c for archive versions 1.x.
function parseCustomDumpHeader(buf) {
    if (buf.length < 11 || buf.toString('latin1', 0, 5) !== 'PGDMP') return null;
    const [vmaj, vmin, vrev] = [buf[5], buf[6], buf[7]];
    const intSize = buf[8];
    let pos = 11;
    const atLeast = (maj, min) => vmaj > maj || (vmaj === maj && vmin >= min);

    const readInt = () => {
        const sign = buf[pos++];
        let value = 0;
        for (let i = 0; i < intSize; i++) value += buf[pos++] * Math.pow(256, i);
        return sign ? -value : value;
    };
    const readStr = () => {
        const len = readInt();
        if (len < 0) return null;
        const s = buf.toString('utf8', pos, pos + len);
        pos += len;
        return s;
    };

    try {
        if (atLeast(1, 15)) pos += 1;
        else if (atLeast(1, 4)) readInt();
        else if (atLeast(1, 2)) pos += 1;

        let dbName = null;
        if (atLeast(1, 4)) {
            for (let i = 0; i < 7; i++) readInt();
            dbName = readStr();
        }
        let serverVersion = null;
        let dumpVersion = null;
        if (atLeast(1, 10)) {
            serverVersion = readStr();
            dumpVersion = readStr();
        }
        if (pos > buf.length) return null;
        return { archiveVersion: `${vmaj}.${vmin}.${vrev}`, dbName, serverVersion, dumpVersion };
    } catch {
        return null;
    }
}

function parseSqlDumpVersions(text) {
    const server = /Dumped from database version (\d+[\w.]*)/.exec(text);
    const tool = /Dumped by pg_dump version (\d+[\w.]*)/.exec(text);
    return { serverVersion: server ? server[1] : null, dumpVersion: tool ? tool[1] : null };
}

const major = (v) => (v ? parseInt(v, 10) || null : null);

function getDumpVersions(dump) {
    let info = null;
    if (dump.format === 'custom') info = parseCustomDumpHeader(readHeader(dump.path));
    else if (dump.format === 'directory') info = parseCustomDumpHeader(readHeader(path.join(dump.path, 'toc.dat')));
    else info = parseSqlDumpVersions(readHeader(dump.path, 8192).toString('utf8'));
    if (!info) return { server: null, tool: null };
    return { server: major(info.serverVersion), tool: major(info.dumpVersion) };
}

function detectDumpFormat(filePath) {
    if (fs.statSync(filePath).isDirectory()) {
        return fs.existsSync(path.join(filePath, 'toc.dat')) ? 'directory' : 'unknown';
    }
    const type = detectContentType(readHeader(filePath));
    if (type === 'custom' || type === 'sql') return type;
    return 'unknown';
}

const SQL_EXTENSIONS = ['.sql'];
const CUSTOM_EXTENSIONS = ['.dump', '.dmp', '.pg_dump', '.backup', '.bak'];
const NAME_HINTS = [/database/i, /backup/i, /dump/i, /\.db$/i, /postgres/i, /pg_/i];

function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (fs.existsSync(path.join(full, 'toc.dat'))) out.push({ path: full, dir: true });
            else out.push(...walk(full));
        } else if (entry.isFile()) {
            out.push({ path: full, dir: false });
        }
    }
    return out;
}

/**
 * Picks the most likely dump inside an extracted archive. Returns {path, format, size} or null.
 */
function findDumpInDirectory(dir) {
    if (fs.existsSync(path.join(dir, 'toc.dat'))) return { path: dir, format: 'directory', size: 0 };

    const candidates = [];
    for (const entry of walk(dir)) {
        if (entry.dir) {
            candidates.push({ path: entry.path, format: 'directory', priority: 3, size: 0 });
            continue;
        }
        const lower = entry.path.toLowerCase();
        const size = fs.statSync(entry.path).size;
        if (!size) continue;
        const type = detectContentType(readHeader(entry.path, 512));
        if (SQL_EXTENSIONS.some(e => lower.endsWith(e))) candidates.push({ path: entry.path, format: 'sql', priority: 1, size });
        else if (type === 'custom') candidates.push({ path: entry.path, format: 'custom', priority: 2, size });
        else if (CUSTOM_EXTENSIONS.some(e => lower.endsWith(e))) candidates.push({ path: entry.path, format: type === 'sql' ? 'sql' : 'custom', priority: 2, size });
        else if (NAME_HINTS.some(p => p.test(path.basename(entry.path)))) candidates.push({ path: entry.path, format: type === 'sql' ? 'sql' : 'unknown', priority: 10, size });
    }

    if (!candidates.length) return null;
    candidates.sort((a, b) => a.priority - b.priority || b.size - a.size);
    return candidates[0];
}

async function gunzipFile(src, dest) {
    const total = fs.statSync(src).size;
    const bar = new ProgressBar('📦 Decompressing', total);
    const counter = new Transform({
        transform(chunk, _enc, cb) {
            bar.update(chunk.length);
            cb(null, chunk);
        }
    });
    await pipeline(fs.createReadStream(src), counter, zlib.createGunzip(), fs.createWriteStream(dest));
    bar.finish();
    return dest;
}

async function gzipIsTar(src) {
    return new Promise((resolve) => {
        const gunzip = zlib.createGunzip();
        const input = fs.createReadStream(src, { end: 64 * 1024 });
        let buf = Buffer.alloc(0);
        const finish = (result) => {
            input.destroy();
            gunzip.destroy();
            resolve(result);
        };
        gunzip.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.length >= 262) finish(isTarHeader(buf));
        });
        gunzip.on('error', () => finish(false));
        gunzip.on('end', () => finish(isTarHeader(buf)));
        input.pipe(gunzip);
    });
}

// On Windows prefer the built-in bsdtar: Git Bash's GNU tar on PATH reads "C:\..." as a remote host.
function tarCommand() {
    if (process.platform !== 'win32') return 'tar';
    const builtIn = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    return fs.existsSync(builtIn) ? builtIn : 'tar';
}

function extractTar(src, destDir, gzipped) {
    fs.mkdirSync(destDir, { recursive: true });
    console.log('📦 Extracting tar archive...');
    runSync(tarCommand(), [gzipped ? '-xzf' : '-xf', src, '-C', destDir]);
}

/**
 * Turns any supported input (archive, compressed or plain dump, dump directory) into a
 * restorable dump: {path, format, size}. Extracted files go under workDir.
 */
async function prepareDump(inputPath, workDir, depth = 0) {
    const stat = fs.statSync(inputPath);
    if (stat.isDirectory()) {
        const found = findDumpInDirectory(inputPath);
        if (!found) throw new Error(`No database dump found in directory ${inputPath}`);
        return found;
    }
    if (!stat.size) throw new Error(`Dump file is empty: ${inputPath}`);

    const type = detectContentType(readHeader(inputPath));
    const name = path.basename(inputPath);

    if ((type === 'gzip' || type === 'tar') && depth < 2) {
        fs.mkdirSync(workDir, { recursive: true });
        if (type === 'gzip' && !(await gzipIsTar(inputPath))) {
            const outName = name.replace(/\.gz$/i, '') === name ? `${name}.out` : name.replace(/\.gz$/i, '');
            const out = await gunzipFile(inputPath, path.join(workDir, outName));
            return prepareDump(out, workDir, depth + 1);
        }
        const extractDir = path.join(workDir, 'extracted');
        extractTar(inputPath, extractDir, type === 'gzip');
        const found = findDumpInDirectory(extractDir);
        if (!found) {
            const files = walk(extractDir).map(f => path.relative(extractDir, f.path));
            throw new Error(`No database dump found in archive. Found: ${files.join(', ') || '(empty)'}`);
        }
        if (/\.gz$/i.test(found.path)) return prepareDump(found.path, path.join(workDir, 'nested'), depth + 1);
        return found;
    }

    return { path: inputPath, format: type === 'custom' ? 'custom' : type === 'sql' ? 'sql' : 'unknown', size: stat.size };
}

function describeDump(dump) {
    const size = dump.format === 'directory' ? '' : `, ${formatFileSize(dump.size || fs.statSync(dump.path).size)}`;
    return `${path.basename(dump.path)} (${dump.format} format${size})`;
}

module.exports = {
    detectContentType,
    detectDumpFormat,
    parseCustomDumpHeader,
    parseSqlDumpVersions,
    getDumpVersions,
    findDumpInDirectory,
    prepareDump,
    describeDump,
    gunzipFile,
    readHeader,
    tarCommand
};

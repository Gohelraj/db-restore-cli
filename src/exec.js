const { spawn, spawnSync } = require('child_process');

class CommandError extends Error {
    constructor(cmd, args, result) {
        const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-5).join('\n');
        super(`${cmd} exited with code ${result.code}${detail ? `: ${detail}` : ''}`);
        this.code = result.code;
        this.stdout = result.stdout;
        this.stderr = result.stderr;
    }
}

// Runs a command without a shell. Arguments are passed verbatim, so no quoting is needed.
function runSync(cmd, args = [], { env, input, allowFail = false, cwd } = {}) {
    const res = spawnSync(cmd, args, { env, input, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (res.error) {
        if (allowFail) return { code: -1, stdout: '', stderr: res.error.message };
        throw new Error(`Failed to run ${cmd}: ${res.error.message}`);
    }
    const result = { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
    if (result.code !== 0 && !allowFail) throw new CommandError(cmd, args, result);
    return result;
}

function commandExists(cmd) {
    return runSync(cmd, ['--version'], { allowFail: true }).code === 0;
}

// Streams output line by line; never buffers the full output in memory.
function runStreaming(cmd, args = [], { env, cwd, stdin, onStdout, onStderr, stdio } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, {
            env,
            cwd,
            stdio: stdio || [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe']
        });

        const lineSplitter = (handler) => {
            let buf = '';
            return {
                push(chunk) {
                    buf += chunk.toString('utf8');
                    let idx;
                    while ((idx = buf.indexOf('\n')) !== -1) {
                        handler(buf.slice(0, idx).replace(/\r$/, ''));
                        buf = buf.slice(idx + 1);
                    }
                },
                flush() {
                    if (buf) handler(buf);
                    buf = '';
                }
            };
        };

        const out = onStdout ? lineSplitter(onStdout) : null;
        const err = onStderr ? lineSplitter(onStderr) : null;
        if (child.stdout) child.stdout.on('data', c => out && out.push(c));
        if (child.stderr) child.stderr.on('data', c => err && err.push(c));

        if (stdin && child.stdin) {
            child.stdin.on('error', () => { /* child exited early; exit code reports the failure */ });
            stdin.on('error', reject);
            stdin.pipe(child.stdin);
        }

        child.on('error', e => reject(new Error(`Failed to run ${cmd}: ${e.message}`)));
        child.on('close', code => {
            if (out) out.flush();
            if (err) err.flush();
            resolve({ code });
        });
    });
}

module.exports = { runSync, runStreaming, commandExists, CommandError };

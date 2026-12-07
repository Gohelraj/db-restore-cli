const readline = require('readline');
const { formatFileSize, formatDuration } = require('./format');

let forcedNonInteractive = false;
const setNonInteractive = () => { forcedNonInteractive = true; };
const isInteractive = () => !forcedNonInteractive && Boolean(process.stdin.isTTY && process.stdout.isTTY);

class NonInteractiveError extends Error {
    constructor(what) {
        super(`Missing required input: ${what} (running non-interactively; pass it as a flag, see --help)`);
    }
}

function withKeys(handler) {
    return new Promise((resolve) => {
        readline.emitKeypressEvents(process.stdin);
        process.stdin.setRawMode(true);
        process.stdin.resume();
        const done = (value) => {
            process.stdin.removeListener('keypress', onKey);
            process.stdin.setRawMode(false);
            process.stdin.pause();
            resolve(value);
        };
        const onKey = (ch, key) => {
            if (key && key.ctrl && key.name === 'c') {
                process.stdin.setRawMode(false);
                console.log('\n❌ Operation cancelled by user');
                process.kill(process.pid, 'SIGINT');
                return;
            }
            handler(ch, key || {}, done);
        };
        process.stdin.on('keypress', onKey);
    });
}

function renderList(title, description, options, currentIndex, decorate) {
    console.clear();
    console.log(`\n${title}`);
    console.log('='.repeat(Math.min(title.length, 80)));
    if (description) console.log(`${description}\n`);
    options.forEach((option, index) => {
        const active = index === currentIndex;
        const line = `${active ? '▶ ' : '  '}${decorate(index)}${index + 1}. ${option}`;
        console.log(active ? `\x1b[36m${line}\x1b[0m` : line);
    });
}

async function select(title, options, { description = '', initial = 0 } = {}) {
    if (!options.length) throw new Error(`${title}: nothing to choose from`);
    if (!isInteractive()) throw new NonInteractiveError(title.replace(/^\W+/, ''));
    let current = Math.min(initial, options.length - 1);
    const draw = () => {
        renderList(title, description, options, current, () => '');
        console.log('\n📋 ↑/↓ to move, Enter to select, Ctrl+C to exit');
    };
    draw();
    return withKeys((ch, key, done) => {
        if (key.name === 'up') current = current > 0 ? current - 1 : options.length - 1;
        else if (key.name === 'down') current = current < options.length - 1 ? current + 1 : 0;
        else if (key.name === 'return') return done(current);
        else if (ch && /^[1-9]$/.test(ch) && Number(ch) <= options.length) current = Number(ch) - 1;
        else return;
        draw();
    });
}

async function multiSelect(title, options, { description = '', preselected = [] } = {}) {
    if (!isInteractive()) throw new NonInteractiveError(title.replace(/^\W+/, ''));
    const chosen = new Set(preselected);
    let current = 0;
    const draw = () => {
        renderList(title, description, options, current, i => (chosen.has(i) ? '[x] ' : '[ ] '));
        console.log(`\n📋 ↑/↓ move, Space toggle, a = all/none, Enter confirm (${chosen.size} selected)`);
    };
    draw();
    return withKeys((ch, key, done) => {
        if (key.name === 'up') current = current > 0 ? current - 1 : options.length - 1;
        else if (key.name === 'down') current = current < options.length - 1 ? current + 1 : 0;
        else if (key.name === 'space') chosen.has(current) ? chosen.delete(current) : chosen.add(current);
        else if (ch === 'a') {
            if (chosen.size === options.length) chosen.clear();
            else options.forEach((_, i) => chosen.add(i));
        } else if (key.name === 'return') return done([...chosen].sort((a, b) => a - b));
        else return;
        draw();
    });
}

async function prompt(question, { defaultValue = '', required = false, what } = {}) {
    if (!isInteractive()) {
        if (defaultValue || !required) return defaultValue;
        throw new NonInteractiveError(what || question.trim());
    }
    const hint = defaultValue ? ` [${defaultValue}]` : '';
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => rl.question(`${question}${hint}: `, resolve));
    rl.close();
    return answer.trim() || defaultValue;
}

async function promptHidden(question, { hasExisting = false } = {}) {
    if (!isInteractive()) return '';
    process.stdout.write(`${question}${hasExisting ? ' [keep current]' : ''}: `);
    let value = '';
    return withKeys((ch, key, done) => {
        if (key.name === 'return' || key.name === 'enter') {
            process.stdout.write('\n');
            return done(value);
        }
        if (key.name === 'backspace') {
            if (value) {
                value = value.slice(0, -1);
                process.stdout.write('\b \b');
            }
            return;
        }
        if (ch && !key.ctrl && !key.meta && ch.length === 1 && ch >= ' ') {
            value += ch;
            process.stdout.write('*');
        }
    });
}

async function confirm(question, { assumeYes = false } = {}) {
    if (assumeYes) return true;
    if (!isInteractive()) throw new NonInteractiveError(`confirmation for "${question}" (use --yes)`);
    const answer = (await prompt(`${question} (y/n)`)).toLowerCase();
    return answer === 'y' || answer === 'yes';
}

// Byte-based progress bar; falls back to coarse log lines when not attached to a terminal.
class ProgressBar {
    constructor(label, total, initial = 0) {
        this.label = label;
        this.total = total || 0;
        this.current = initial;
        this.startBytes = initial;
        this.startTime = Date.now();
        this.lastRender = 0;
        this.lastLoggedPct = -10;
        this.tty = Boolean(process.stderr.isTTY);
    }

    update(delta) {
        this.current += delta;
        const now = Date.now();
        if (now - this.lastRender < 150) return;
        this.lastRender = now;
        this.render();
    }

    render() {
        const elapsed = (Date.now() - this.startTime) / 1000;
        const rate = elapsed > 0 ? (this.current - this.startBytes) / elapsed : 0;
        const pct = this.total ? Math.min(100, (this.current / this.total) * 100) : 0;
        const eta = rate > 0 && this.total ? (this.total - this.current) / rate : Infinity;
        const sizes = `${formatFileSize(this.current)}${this.total ? ` / ${formatFileSize(this.total)}` : ''}`;
        if (this.tty) {
            const width = 25;
            const filled = this.total ? Math.round((pct / 100) * width) : 0;
            const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
            const line = `${this.label} ${bar} ${pct.toFixed(1)}% ${sizes} ${formatFileSize(rate)}/s ETA ${formatDuration(eta)}`;
            process.stderr.write(`\r\x1b[K${line}`);
        } else if (pct - this.lastLoggedPct >= 10) {
            this.lastLoggedPct = Math.floor(pct / 10) * 10;
            console.error(`${this.label} ${pct.toFixed(0)}% (${sizes})`);
        }
    }

    finish() {
        this.render();
        if (this.tty) process.stderr.write('\n');
    }
}

// Single-line status for long-running steps without a known total.
class StatusLine {
    constructor(label) {
        this.label = label;
        this.count = 0;
        this.start = Date.now();
        this.last = 0;
        this.tty = Boolean(process.stderr.isTTY);
    }

    tick(detail = '') {
        this.count++;
        const now = Date.now();
        if (!this.tty || now - this.last < 200) return;
        this.last = now;
        const elapsed = formatDuration((now - this.start) / 1000);
        const cols = process.stderr.columns || 100;
        const line = `${this.label} ${this.count} items | ${elapsed} | ${detail}`;
        process.stderr.write(`\r\x1b[K${line.slice(0, cols - 1)}`);
    }

    finish(message) {
        if (this.tty) process.stderr.write('\r\x1b[K');
        if (message) console.log(message);
    }
}

module.exports = {
    isInteractive,
    setNonInteractive,
    NonInteractiveError,
    select,
    multiSelect,
    prompt,
    promptHidden,
    confirm,
    ProgressBar,
    StatusLine
};

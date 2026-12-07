function formatFileSize(bytes) {
    if (!bytes) return '0 Bytes';
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);
    return `${Math.round(bytes / Math.pow(1024, i) * 100) / 100} ${sizes[i]}`;
}

function formatDate(date) {
    return new Date(date).toISOString().replace('T', ' ').substring(0, 19);
}

function formatDuration(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '--';
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return `${h}h${String(m).padStart(2, '0')}m`;
    if (m) return `${m}m${String(sec).padStart(2, '0')}s`;
    return `${sec}s`;
}

// Parses "30d", "12h", "2w" into milliseconds.
function parseAge(text) {
    const match = /^(\d+)\s*([hdw])$/i.exec(String(text || '').trim());
    if (!match) return null;
    const unit = { h: 3600e3, d: 86400e3, w: 7 * 86400e3 }[match[2].toLowerCase()];
    return parseInt(match[1], 10) * unit;
}

module.exports = { formatFileSize, formatDate, formatDuration, parseAge };

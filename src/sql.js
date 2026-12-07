const MAX_IDENT_LENGTH = 63;
const DB_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

function quoteIdent(name) {
    return `"${String(name).replace(/"/g, '""')}"`;
}

function quoteLiteral(value) {
    return `'${String(value).replace(/'/g, "''")}'`;
}

function validateDatabaseName(name) {
    if (!name || !name.trim()) return 'Database name is required';
    if (Buffer.byteLength(name, 'utf8') > MAX_IDENT_LENGTH) return `Database name must be at most ${MAX_IDENT_LENGTH} bytes`;
    if (!DB_NAME_PATTERN.test(name)) return 'Database name may only contain letters, digits, "_", "-" and "." and must not start with "-" or "."';
    return null;
}

module.exports = { quoteIdent, quoteLiteral, validateDatabaseName, MAX_IDENT_LENGTH };

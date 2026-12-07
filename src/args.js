const { parseArgs } = require('util');

const COMMANDS = ['restore', 'cleanup', 'history', 'config'];
const MODES = ['new', 'existing', 'replace'];

const OPTIONS = {
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
    config: { type: 'boolean' },
    'no-update-check': { type: 'boolean' },
    'non-interactive': { type: 'boolean' },
    yes: { type: 'boolean', short: 'y' },

    source: { type: 'string' },
    profile: { type: 'string' },
    env: { type: 'string' },
    service: { type: 'string' },
    backup: { type: 'string' },
    latest: { type: 'boolean' },
    file: { type: 'string' },
    db: { type: 'string' },
    mode: { type: 'string' },
    confirm: { type: 'string' },
    'repeat-last': { type: 'boolean' },
    docker: { type: 'boolean' },
    'pg-version': { type: 'string' },
    dbeaver: { type: 'boolean' },
    'no-dbeaver': { type: 'boolean' },
    'dbeaver-folder': { type: 'string' },
    'no-dbeaver-password': { type: 'boolean' },

    'older-than': { type: 'string' },
    'dry-run': { type: 'boolean' }
};

const HELP = `
Usage: db-restore [command] [options]

Commands:
  restore (default)   Restore a PostgreSQL database from S3 or a local dump
  cleanup             Drop databases / containers previously restored by this tool
  history             Show recent restores
  config              Re-run the configuration wizard (same as --config)

Restore options:
  --source <cloud|local>  Backup source (inferred from --env or --file)
  --profile <name>        AWS profile (cloud)
  --env <dev|stage|prod>  Environment / S3 bucket (cloud)
  --service <name>        Service folder in the bucket (cloud)
  --backup <file|key>     Backup filename or S3 key (cloud)
  --latest                Use the newest backup for the service (cloud)
  --file <path>           Local dump file or directory (local)
  --db <name>             Target database (default: generated from service and date)
  --mode <new|existing|replace>
                          new: create (default), existing: restore into, replace: drop & recreate
  --docker                Restore into a throwaway Docker container instead of the configured server
  --pg-version <major>    Postgres image version for --docker (default: detected from dump)
  --confirm <db name>     Required with --mode replace on prod-like databases when non-interactive
  --repeat-last           Repeat the most recent restore (combine with --latest for a fresh backup)
  --dbeaver / --no-dbeaver  Add (or skip) a DBeaver connection
  --dbeaver-folder <name> DBeaver folder for the connection
  --no-dbeaver-password   Don't save the password in DBeaver (it will prompt instead)

Cleanup options:
  --older-than <30d|12h|2w>  Only databases restored before this age
  --dry-run                  Show what would be removed

General:
  -y, --yes               Skip confirmations (except prod-like drops, see --confirm)
  --non-interactive       Never prompt; fail if required input is missing (automatic without a TTY)
  --no-update-check       Skip checking GitHub for a newer release
  -v, --version           Print version
  -h, --help              Show this help

Examples:
  db-restore
  db-restore --env dev --profile dev --service orders --latest --yes
  db-restore --file ./orders.dump --db orders_copy --docker --yes
  db-restore --repeat-last --latest
  db-restore cleanup --older-than 14d
`;

class UsageError extends Error {}

function parseCli(argv) {
    let parsed;
    try {
        parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    } catch (e) {
        throw new UsageError(e.message);
    }
    const { values, positionals } = parsed;
    if (positionals.length > 1) throw new UsageError(`Unexpected arguments: ${positionals.slice(1).join(' ')}`);
    const command = positionals[0] || (values.config ? 'config' : 'restore');
    if (!COMMANDS.includes(command)) throw new UsageError(`Unknown command "${command}"`);

    if (values.mode && !MODES.includes(values.mode)) throw new UsageError(`--mode must be one of: ${MODES.join(', ')}`);
    if (values.source && !['cloud', 'local'].includes(values.source)) throw new UsageError('--source must be cloud or local');
    if (values.file && (values.env || values.service || values.backup || values.latest)) {
        throw new UsageError('--file cannot be combined with cloud options (--env, --service, --backup, --latest)');
    }
    if (values.backup && values.latest) throw new UsageError('Use either --backup or --latest, not both');
    if (values.dbeaver && values['no-dbeaver']) throw new UsageError('Use either --dbeaver or --no-dbeaver');
    if (values['pg-version'] && !/^\d+$/.test(values['pg-version'])) throw new UsageError('--pg-version must be a major version number, e.g. 16');

    const source = values.source || (values.file ? 'local' : (values.env || values.service || values.backup || values.latest) ? 'cloud' : undefined);

    return {
        command,
        help: Boolean(values.help),
        version: Boolean(values.version),
        updateCheck: !values['no-update-check'],
        nonInteractive: Boolean(values['non-interactive']),
        yes: Boolean(values.yes),
        source,
        profile: values.profile,
        env: values.env,
        service: values.service,
        backup: values.backup,
        latest: Boolean(values.latest),
        file: values.file,
        db: values.db,
        mode: values.mode,
        confirm: values.confirm,
        repeatLast: Boolean(values['repeat-last']),
        docker: Boolean(values.docker),
        pgVersion: values['pg-version'],
        dbeaver: values.dbeaver ? true : values['no-dbeaver'] ? false : undefined,
        dbeaverFolder: values['dbeaver-folder'],
        dbeaverPassword: !values['no-dbeaver-password'],
        olderThan: values['older-than'],
        dryRun: Boolean(values['dry-run'])
    };
}

module.exports = { parseCli, HELP, UsageError };

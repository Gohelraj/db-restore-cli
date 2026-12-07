#!/usr/bin/env node
const { parseCli, HELP, UsageError } = require('./src/args');
const { version } = require('./src/version');
const ui = require('./src/ui');
const ConfigManager = require('./src/config-manager');

async function main() {
    let opts;
    try {
        opts = parseCli(process.argv.slice(2));
    } catch (error) {
        if (!(error instanceof UsageError)) throw error;
        console.error(`❌ ${error.message}\nRun "db-restore --help" for usage.`);
        process.exit(2);
    }

    if (opts.help) return console.log(HELP.trim());
    if (opts.version) return console.log(version);
    if (opts.nonInteractive) ui.setNonInteractive();

    const configManager = new ConfigManager();
    if (opts.command === 'config') {
        if (!ui.isInteractive()) throw new Error('Configuration requires an interactive terminal');
        return configManager.runSetup();
    }

    if (configManager.configExists()) {
        configManager.load();
        configManager.migratePlaintextPassword();
    } else if (ui.isInteractive()) {
        console.log('👋 Welcome! First-time setup required.\n');
        await configManager.runSetup();
    }

    // config.js reads process.env at load time, so it must be required after applyToEnv().
    configManager.applyToEnv();

    const { checkForUpdate, printUpdateNotice } = require('./src/update-check');
    const update = opts.updateCheck ? checkForUpdate() : Promise.resolve(null);
    const { runCleanup, printHistory } = require('./src/flows/cleanup');

    if (opts.command === 'history') {
        printHistory();
    } else if (opts.command === 'cleanup') {
        await runCleanup(opts);
    } else {
        const RestoreFlow = require('./src/flows/restore');
        const next = await new RestoreFlow(opts).run();
        if (next === 'cleanup') await runCleanup(opts);
    }

    printUpdateNotice(await update);
}

const interrupted = (signal) => {
    console.log(`\n\n⚠️  ${signal === 'SIGINT' ? 'Interrupted' : 'Terminated'}. Cleaning up...`);
    process.exit(130);
};
process.on('SIGINT', interrupted);
process.on('SIGTERM', interrupted);

main().then(() => process.exit(0)).catch(error => {
    if (error instanceof ui.NonInteractiveError) console.error(`\n❌ ${error.message}`);
    else console.error(`\n❌ Error: ${error.message}`);
    process.exit(1);
});

require('dotenv').config({ quiet: true });
const path = require('path');
const os = require('os');

module.exports = {
    environments: {
        dev: process.env.S3_BUCKET_DEV,
        stage: process.env.S3_BUCKET_STAGE,
        prod: process.env.S3_BUCKET_PROD
    },

    aws: {
        regions: {
            dev: process.env.AWS_REGION_DEV || 'ap-south-1',
            stage: process.env.AWS_REGION_STAGE || 'eu-south-1',
            prod: process.env.AWS_REGION_PROD || 'eu-south-1'
        },
        profiles: process.env.AWS_PROFILES ? process.env.AWS_PROFILES.split(',').map(p => p.trim()).filter(Boolean) : ['dev', 'stage', 'prod', 'default']
    },

    postgres: {
        user: process.env.PG_USER || 'postgres',
        password: process.env.PG_PASSWORD || process.env.PGPASSWORD || '',
        host: process.env.PG_HOST || 'localhost',
        port: parseInt(process.env.PG_PORT, 10) || 5432
    },

    app: {
        localTempDir: process.env.LOCAL_TEMP_DIR || path.join(os.tmpdir(), 'db-restore')
    }
};

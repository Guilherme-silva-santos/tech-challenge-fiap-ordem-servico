import { getTestDatabaseUrl } from './test-database';

process.env.SERVICE_ORDER_DATABASE_URL = getTestDatabaseUrl();
process.env.MESSAGING_DRIVER = 'memory';
process.env.LOG_LEVEL = 'silent';

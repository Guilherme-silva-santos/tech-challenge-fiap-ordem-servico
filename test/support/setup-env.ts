import { getTestDatabaseUrl } from './test-database';

process.env.SERVICE_ORDER_DATABASE_URL = getTestDatabaseUrl();
process.env.MESSAGING_DRIVER = 'memory';
process.env.WORKSHOP_API_BASE_URL = 'http://workshop-api.invalid';
process.env.JWT_ACCESS_SECRET = 'fictional-test-secret';
process.env.LOG_LEVEL = 'silent';

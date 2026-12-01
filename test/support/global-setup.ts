import { execFileSync } from 'node:child_process';
import { getTestDatabaseUrl } from './test-database';

export default function globalSetup(): void {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, SERVICE_ORDER_DATABASE_URL: getTestDatabaseUrl() },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

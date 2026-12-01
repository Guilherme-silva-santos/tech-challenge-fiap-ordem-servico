export const DATABASE_URL_ENV = 'SERVICE_ORDER_DATABASE_URL';

export function getDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env[DATABASE_URL_ENV];
  if (!url) {
    throw new Error(`Defina a env ${DATABASE_URL_ENV}.`);
  }
  return url;
}

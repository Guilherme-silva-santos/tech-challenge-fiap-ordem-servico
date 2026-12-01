export function getTestDatabaseUrl(): string {
  const url =
    process.env.TEST_DATABASE_URL ??
    'postgresql://service_order:service_order_dev@localhost:5434/service_order_test';
  if (!new URL(url).pathname.endsWith('_test')) {
    throw new Error('O banco dos testes precisa terminar com "_test".');
  }
  return url;
}

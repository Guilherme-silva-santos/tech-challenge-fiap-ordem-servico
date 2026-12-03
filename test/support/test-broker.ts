export function getTestBrokerUrl(): string {
  return (
    process.env.TEST_RABBITMQ_URL ??
    'amqp://service_order:service_order_dev@localhost:5673'
  );
}

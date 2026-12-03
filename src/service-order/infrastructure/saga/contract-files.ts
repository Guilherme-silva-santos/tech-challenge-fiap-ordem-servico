import type { EventContract } from './event-contracts';

export function contractFileName({ type, version }: EventContract): string {
  return `${type}.v${version}.schema.json`;
}

export function contractDocument({
  direction,
  description,
  schema,
}: EventContract): string {
  return `${JSON.stringify(
    { ...schema, description, 'x-direction': direction },
    null,
    2,
  )}\n`;
}

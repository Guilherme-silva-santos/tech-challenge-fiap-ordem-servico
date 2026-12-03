import { type ArgumentMetadata, ValidationPipe } from '@nestjs/common';

export class BodyValidationPipe extends ValidationPipe {
  constructor() {
    super({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  }

  override transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    return metadata.type === 'body'
      ? super.transform(value, metadata)
      : Promise.resolve(value);
  }
}

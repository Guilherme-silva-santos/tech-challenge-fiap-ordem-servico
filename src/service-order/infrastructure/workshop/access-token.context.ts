import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

@Injectable()
export class AccessTokenContext {
  private readonly storage = new AsyncLocalStorage<string>();

  run<T>(token: string, callback: () => T): T {
    return this.storage.run(token, callback);
  }

  current(): string | undefined {
    return this.storage.getStore();
  }
}

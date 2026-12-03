import {
  After,
  AfterAll,
  Before,
  BeforeAll,
  setDefaultTimeout,
  setWorldConstructor,
  World,
  type IWorldOptions,
} from '@cucumber/cucumber';
import globalSetup from '../../support/global-setup';
import { SagaHarness } from '../../support/saga-harness';

setDefaultTimeout(20_000);

const harness = new SagaHarness('bdd');

export class ServiceOrderWorld extends World {
  readonly harness = harness;
  orderId = '';
  lastStatus = 0;
  lastMessageId = '';

  constructor(options: IWorldOptions) {
    super(options);
  }
}

setWorldConstructor(ServiceOrderWorld);

BeforeAll(async () => {
  globalSetup();
  await harness.setup();
});

Before({ tags: 'not @prazo-curto' }, () => harness.start());

Before({ tags: '@prazo-curto' }, () =>
  harness.start({ SAGA_APPROVAL_TIMEOUT_MS: '500' }),
);

After(() => harness.stop());

AfterAll(() => harness.teardown());

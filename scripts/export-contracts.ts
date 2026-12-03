import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  contractFileName,
  contractDocument,
} from '../src/service-order/infrastructure/saga/contract-files';
import { EVENT_CONTRACTS } from '../src/service-order/infrastructure/saga/event-contracts';

const directory = join(__dirname, '..', 'contracts', 'events');
rmSync(directory, { recursive: true, force: true });
mkdirSync(directory, { recursive: true });
for (const contract of EVENT_CONTRACTS) {
  writeFileSync(
    join(directory, contractFileName(contract)),
    contractDocument(contract),
  );
}
console.log(`${EVENT_CONTRACTS.length} contratos exportados para ${directory}`);

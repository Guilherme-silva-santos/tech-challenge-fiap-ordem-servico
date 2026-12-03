import { ImmediateTransactionRunner } from './transaction-runner';

describe('ImmediateTransactionRunner', () => {
  const runner = new ImmediateTransactionRunner();

  it('devolve o resultado sem desfazer nada', async () => {
    const rollback = jest.fn();
    const result = await runner.run(() => {
      runner.onRollback(rollback);
      return Promise.resolve(7);
    });
    expect(result).toBe(7);
    expect(rollback).not.toHaveBeenCalled();
  });

  it('desfaz em ordem inversa, inclusive o que veio de execução aninhada', async () => {
    const calls: string[] = [];
    await expect(
      runner.run(async () => {
        runner.onRollback(() => calls.push('a'));
        await runner.run(() => {
          runner.onRollback(() => calls.push('b'));
          return Promise.resolve();
        });
        throw new Error('falhou');
      }),
    ).rejects.toThrow('falhou');
    expect(calls).toEqual(['b', 'a']);
  });

  it('ignora registro fora de uma execução', () => {
    expect(() => runner.onRollback(jest.fn())).not.toThrow();
  });
});

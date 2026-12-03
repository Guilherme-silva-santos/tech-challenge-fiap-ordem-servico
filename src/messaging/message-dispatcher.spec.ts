import { InMemoryProcessedMessageStore } from './idempotency/processed-message.store';
import { MessageDispatcher } from './message-dispatcher';
import { createEnvelope } from './message-envelope';
import type { MessageHandler } from './message-handler';
import { ImmediateTransactionRunner } from './transaction/transaction-runner';
import { currentSagaContext } from '../saga-context/saga-context';

const opts = { sagaId: 'saga-1', correlationId: 'corr-1' };

describe('MessageDispatcher', () => {
  let dispatcher: MessageDispatcher;
  let handler: MessageHandler & { handle: jest.Mock };

  beforeEach(() => {
    const runner = new ImmediateTransactionRunner();
    dispatcher = new MessageDispatcher(
      new InMemoryProcessedMessageStore(runner),
      runner,
    );
    handler = { type: 'a.b', handle: jest.fn().mockResolvedValue(undefined) };
    dispatcher.register(handler);
  });

  it('chama o handler dentro do SagaContext', async () => {
    let ctx;
    handler.handle.mockImplementation(() => {
      ctx = currentSagaContext();
      return Promise.resolve();
    });
    await dispatcher.dispatch(createEnvelope('a.b', {}, opts));
    expect(ctx).toEqual(opts);
    expect(currentSagaContext()).toBeUndefined();
  });

  it('ignora mensagem já processada', async () => {
    const env = createEnvelope('a.b', {}, opts);
    expect(await dispatcher.dispatch(env)).toBe('processed');
    expect(await dispatcher.dispatch(env)).toBe('duplicate');
    expect(handler.handle).toHaveBeenCalledTimes(1);
  });

  it('processa uma vez mensagens duplicadas simultâneas', async () => {
    const env = createEnvelope('a.b', {}, opts);
    await Promise.all([dispatcher.dispatch(env), dispatcher.dispatch(env)]);
    expect(handler.handle).toHaveBeenCalledTimes(1);
  });

  it('descarta tipo sem handler sem lançar erro', async () => {
    await expect(
      dispatcher.dispatch(createEnvelope('desconhecido', {}, opts)),
    ).resolves.toBe('unhandled');
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('propaga erro do handler e desfaz a marca de processada', async () => {
    const env = createEnvelope('a.b', {}, opts);
    handler.handle.mockRejectedValueOnce(new Error('boom'));
    await expect(dispatcher.dispatch(env)).rejects.toThrow('boom');
    await dispatcher.dispatch(env);
    expect(handler.handle).toHaveBeenCalledTimes(2);
  });

  it('lista os tipos registrados', () => {
    dispatcher.register({ type: 'c.d', handle: jest.fn() });
    expect(dispatcher.types()).toEqual(['a.b', 'c.d']);
  });

  it('rejeita handler duplicado', () => {
    expect(() => dispatcher.register(handler)).toThrow('Já existe handler');
  });
});

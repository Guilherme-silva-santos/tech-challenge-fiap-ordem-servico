import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export type WorkshopBehavior = (
  request: IncomingMessage,
  response: ServerResponse,
) => void;

export const respond =
  (status: number, body: unknown): WorkshopBehavior =>
  (_, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

export const notFound = respond(404, {
  statusCode: 404,
  error: 'RegistroNaoEncontrado',
  message: 'Registro não encontrado',
});

export const neverRespond: WorkshopBehavior = () => undefined;

export const stallBody: WorkshopBehavior = (_, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.write('{');
};

export const dropConnection: WorkshopBehavior = (request) => {
  request.socket.destroy();
};

export class FakeWorkshopApi {
  readonly requests: { path: string; authorization?: string }[] = [];
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly behaviors = new Map<string, WorkshopBehavior>();
  private behavior: WorkshopBehavior = notFound;

  constructor() {
    this.server = createServer((request, response) => {
      const path = request.url ?? '';
      this.requests.push({
        path,
        authorization: request.headers.authorization,
      });
      (this.behaviors.get(path) ?? this.behavior)(request, response);
    });
    this.server.on('connection', (socket) => this.sockets.add(socket));
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
  }

  get baseUrl(): string {
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  otherwise(behavior: WorkshopBehavior): void {
    this.behavior = behavior;
  }

  on(path: string, behavior: WorkshopBehavior): void {
    this.behaviors.set(path, behavior);
  }

  reset(): void {
    this.requests.length = 0;
    this.behaviors.clear();
    this.behavior = notFound;
  }

  async stop(): Promise<void> {
    this.sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => this.server.close(resolve));
  }
}

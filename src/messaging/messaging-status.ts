export abstract class MessagingStatus {
  abstract isConnected(): boolean;
}

export class AlwaysConnected extends MessagingStatus {
  isConnected(): boolean {
    return true;
  }
}

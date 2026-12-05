export type RealtimeEvent = {
  channel: string;
  type: string;
  payload: Readonly<Record<string, unknown>>;
  occurredAt: string;
};

export interface RealtimeProvider {
  publish(event: RealtimeEvent): Promise<void>;
  subscribe(channel: string, listener: (event: RealtimeEvent) => void): () => void;
}

class LocalRealtimeProvider implements RealtimeProvider {
  private readonly listeners = new Map<string, Set<(event: RealtimeEvent) => void>>();

  async publish(event: RealtimeEvent): Promise<void> {
    this.listeners.get(event.channel)?.forEach((listener) => listener(event));
  }

  subscribe(channel: string, listener: (event: RealtimeEvent) => void): () => void {
    const channelListeners = this.listeners.get(channel) ?? new Set();
    channelListeners.add(listener);
    this.listeners.set(channel, channelListeners);
    return () => channelListeners.delete(listener);
  }
}

const provider = new LocalRealtimeProvider();
export function getRealtimeProvider(): RealtimeProvider { return provider; }

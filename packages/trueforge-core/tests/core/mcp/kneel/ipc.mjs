// A single SDK connection per isolated child. The parent owns the real fixture.
export function ipcTransport(channel) {
  const receive = message => transport.onmessage?.(message);
  const transport = {
    async start() {
      channel.on('message', receive);
    },
    send(message) {
      return new Promise((resolve, reject) => {
        channel.send(message, error => (error ? reject(error) : resolve()));
      });
    },
    async close() {
      channel.off('message', receive);
      transport.onclose?.();
    },
  };
  return transport;
}

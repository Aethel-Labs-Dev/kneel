import { serve } from '@hono/node-server';
import { operator } from './operator.mjs';
const op = await operator();
const server = serve({ fetch: op.app.fetch, hostname: '127.0.0.1', port: 0 }, info => {
  console.log('Kneel temporary review fixture: http://127.0.0.1:' + info.port + '/');
});
function close() {
  server.close(() => {
    void op.close();
  });
}
process.once('SIGINT', close);
process.once('SIGTERM', close);

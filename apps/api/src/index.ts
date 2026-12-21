import { createApp } from './app';
import { createDbPool } from './db/pool';

const port = Number(process.env.PORT ?? 3000);
const db = createDbPool();

const server = createApp(db)
  .listen(port)
  .on('listening', () => {
    console.log(`tempercv-api listening on :${port}`);
  });

// Close the pool handle so tsx watch restarts and Ctrl-C exit cleanly.
async function shutdown(): Promise<void> {
  server.close();
  await db.end();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

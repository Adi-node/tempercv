import { createApp } from './app';

const port = Number(process.env.PORT ?? 3000);

createApp()
  .listen(port)
  .on('listening', () => {
    console.log(`tempercv-api listening on :${port}`);
  });

import { createApp } from './app.js';
import { env } from './config/env.js';

const app = createApp();

app.listen(env.port, () => {
  console.info(`Elyndor Store API listening on port ${env.port} (${env.nodeEnv})`);
});

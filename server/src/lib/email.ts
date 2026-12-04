import { env } from '../config/env.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export async function sendTransactionalEmail(msg: EmailMessage): Promise<void> {
  if (env.nodeEnv !== 'test') {
    console.info(`[Email -> ${msg.to}] (${env.emailFrom}) ${msg.subject}\n${msg.text}`);
  }
}

import { handleEmail } from './handler';
import type { Env } from './handler';

export default {
  async email(message, env) {
    // Throwing makes Email Routing answer with a temporary SMTP error, so the sender retries.
    await handleEmail(message, env, (input, init) => fetch(input, init));
  },
} satisfies ExportedHandler<Env>;

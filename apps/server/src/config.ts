import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    HOST: z.string().default('0.0.0.0'),
    DATA_DIR: z.string().default('./data'),
    STATIC_DIR: z.string().default('../web/dist'),
    /** The public marketing site served at / (the app itself is under /app/). */
    SITE_DIR: z.string().default('../site/public'),
    /** "access" verifies Cloudflare Access JWTs; "dev" trusts everyone (local development only). */
    AUTH_MODE: z.enum(['access', 'dev']).default('access'),
    /** e.g. "yourteam.cloudflareaccess.com" */
    ACCESS_TEAM_DOMAIN: z.string().default(''),
    /** Application Audience (AUD) tag from the Access application */
    ACCESS_AUD: z.string().default(''),
    /** Identities allowed in, matched case-insensitively against the JWT email claim */
    ACCESS_ALLOWED_EMAILS: csv,
    /** Access service token client IDs allowed in (for the email worker, extension, scripts) */
    ACCESS_ALLOWED_SERVICE_TOKENS: csv,
    /** Public URL of the app, for links in notifications and the VAPID subject */
    APP_URL: z.string().url().optional(),
    /** Web Push keys (generate with `npx web-push generate-vapid-keys`) */
    VAPID_PUBLIC_KEY: z.string().default(''),
    VAPID_PRIVATE_KEY: z.string().default(''),
    /** ntfy server and topic for the fallback channel; empty topic turns ntfy off */
    NTFY_URL: z.string().url().default('https://ntfy.sh'),
    NTFY_TOPIC: z.string().default(''),
    NTFY_TOKEN: z.string().default(''),
    /** SMTP connection URL for email, e.g. smtps://user:pass@smtp.example.com:465 */
    SMTP_URL: z.string().default(''),
    SMTP_FROM: z.string().default(''),
    /** Email to task: shared secret the Email Worker sends, the base address shown in the app
     * (e.g. tasks@example.com), and senders allowed to use the plain address (comma-separated). */
    INBOUND_EMAIL_SECRET: z.string().default(''),
    INBOUND_EMAIL_ADDRESS: z.string().default(''),
    INBOUND_EMAIL_ALLOWED_SENDERS: z.string().default(''),
  })
  .superRefine((c, ctx) => {
    if (c.AUTH_MODE === 'access') {
      for (const key of ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'] as const) {
        if (!c[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required when AUTH_MODE=access' });
      }
      if (c.ACCESS_ALLOWED_EMAILS.length === 0 && c.ACCESS_ALLOWED_SERVICE_TOKENS.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['ACCESS_ALLOWED_EMAILS'],
          message: 'list at least one allowed email when AUTH_MODE=access',
        });
      }
    }
    if (c.AUTH_MODE === 'dev' && c.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_MODE'],
        message: 'AUTH_MODE=dev is not allowed in production',
      });
    }
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

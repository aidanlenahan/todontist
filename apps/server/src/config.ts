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

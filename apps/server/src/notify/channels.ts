/** Delivery channels: Web Push (VAPID), ntfy and SMTP email. Each is off unless configured. */
import nodemailer, { type Transporter } from 'nodemailer';
import * as webpush from 'web-push';
import type { Config } from '../config.js';

export interface Message {
  id: string;
  title: string;
  body: string;
  /** App path, e.g. /app/task/123 */
  url: string;
  taskId: string | null;
  urgent: boolean;
  /** Show Complete/Snooze actions */
  actions: boolean;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushResult = 'ok' | 'gone' | { error: string };

export interface Channels {
  readonly pushKey: string | null;
  readonly ntfy: { url: string; topic: string } | null;
  readonly email: boolean;
  push(target: PushTarget, msg: Message): Promise<PushResult>;
  sendNtfy(msg: Message): Promise<void>;
  sendEmail(to: string, subject: string, text: string, html?: string): Promise<void>;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export function createChannels(config: Config): Channels {
  const appUrl = (config.APP_URL ?? '').replace(/\/$/, '');
  const pushOn = !!(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY);
  const vapid = pushOn
    ? {
        // Push services require an https: or mailto: subject.
        subject: appUrl.startsWith('https:') ? appUrl : 'mailto:todontist@localhost',
        publicKey: config.VAPID_PUBLIC_KEY,
        privateKey: config.VAPID_PRIVATE_KEY,
      }
    : null;
  const ntfy = config.NTFY_TOPIC
    ? { url: config.NTFY_URL.replace(/\/$/, ''), topic: config.NTFY_TOPIC }
    : null;
  let mailer: Transporter | null = null;
  const mail = () => (mailer ??= nodemailer.createTransport(config.SMTP_URL));

  return {
    pushKey: vapid?.publicKey ?? null,
    ntfy,
    email: !!config.SMTP_URL,

    async push(target, msg) {
      if (!vapid) return { error: 'push is not configured' };
      try {
        await webpush.sendNotification(
          { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
          JSON.stringify(msg),
          {
            vapidDetails: vapid,
            TTL: 60 * 60 * 12,
            urgency: msg.urgent ? 'high' : 'normal',
            timeout: 15_000,
          },
        );
        return 'ok';
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) return 'gone';
        return { error: status ? `HTTP ${status}` : errText(e) };
      }
    },

    async sendNtfy(msg) {
      if (!ntfy) throw new Error('ntfy is not configured');
      const link = appUrl ? appUrl + msg.url : undefined;
      const res = await fetch(ntfy.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(config.NTFY_TOKEN ? { authorization: `Bearer ${config.NTFY_TOKEN}` } : {}),
        },
        body: JSON.stringify({
          topic: ntfy.topic,
          title: msg.title,
          message: msg.body || msg.title,
          priority: msg.urgent ? 5 : 4,
          tags: ['bell'],
          ...(link
            ? { click: link, actions: [{ action: 'view', label: 'Open', url: link, clear: true }] }
            : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
    },

    async sendEmail(to, subject, text, html) {
      if (!config.SMTP_URL) throw new Error('email is not configured');
      await mail().sendMail({ from: config.SMTP_FROM || undefined, to, subject, text, html });
    },
  };
}

export { errText };

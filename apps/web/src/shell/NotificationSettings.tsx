/** Notification settings: this device's push, other devices, ntfy, email, digests and the default reminder. */
import { useCallback, useEffect, useState } from 'react';
import type { SettingsPatch } from '@todontist/sync';
import { run } from '../actions.js';
import { useData } from '../data.js';
import {
  deviceState,
  disablePush,
  enablePush,
  getNotifyConfig,
  isIos,
  listDevices,
  removeDevice,
  sendTest,
  type Device,
  type DeviceState,
  type NotifyConfig,
} from '../notify.js';
import { Modal } from '../ui/dialog.js';
import { Icon } from '../ui/icons.js';
import { openSheet } from '../ui/sheet.js';
import { showToast } from '../ui/toast.js';

export function openNotificationSettings(): void {
  openSheet((close) => (
    <Modal label="Notification settings" onClose={close} className="dialog-large notify-settings">
      <h2 className="dialog-title">Notifications</h2>
      <NotificationSettingsBody />
      <div className="dialog-actions">
        <button type="button" className="btn btn-primary" onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  ));
}

const patch = (args: SettingsPatch) => run({ type: 'settings_update', args }, { toast: false, undo: false });
const notif = (n: NonNullable<SettingsPatch['notifications']>) => patch({ notifications: n });

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const AUTO_REMINDER = [
  { v: null, label: 'No automatic reminder' },
  { v: 0, label: 'At the time of the task' },
  { v: 10, label: '10 minutes before' },
  { v: 30, label: '30 minutes before' },
  { v: 60, label: '1 hour before' },
];

function resultText(r: Record<string, string>): string {
  const parts = Object.entries(r).map(([k, v]) => `${k}: ${v}`);
  return parts.length ? `Test sent. ${parts.join(' · ')}` : 'Nothing was sent: no channel is turned on.';
}

async function test(channel?: 'push' | 'ntfy' | 'email') {
  try {
    const r = await sendTest(channel);
    const failed = Object.values(r).some(
      (v) => v !== 'ok' && !/^\d+\/\d+ devices$/.test(v) && !v.startsWith('0/'),
    );
    showToast({ message: resultText(r), tone: failed ? 'error' : 'info', timeout: 7000 });
  } catch {
    showToast({ message: 'Couldn’t send the test. Are you online?', tone: 'error' });
  }
}

function since(iso: string | null): string {
  if (!iso) return 'never used';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return 'used just now';
  if (m < 60) return `used ${m} min ago`;
  if (m < 60 * 24) return `used ${Math.round(m / 60)} h ago`;
  return `used ${Math.round(m / 1440)} d ago`;
}

/** The settings themselves: shown in their own dialog and in Settings › Notifications. */
export function NotificationSettingsBody() {
  const { state } = useData();
  const s = state.settings;
  const n = s.notifications;
  const [config, setConfig] = useState<NotifyConfig | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [me, setMe] = useState<{ state: DeviceState; endpoint?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState(n.digestEmail ?? '');

  const reload = useCallback(async () => {
    const [cfg, devs, dev] = await Promise.all([
      getNotifyConfig().catch(() => null),
      listDevices().catch(() => null),
      deviceState(),
    ]);
    setConfig(cfg);
    setDevices(devs);
    setMe(dev);
  }, []);
  useEffect(() => void reload(), [reload]);

  const toggleThisDevice = async () => {
    if (!config?.push) return;
    setBusy(true);
    setError(null);
    if (me?.state === 'on') await disablePush();
    else setError(await enablePush(config.push.publicKey));
    setBusy(false);
    await reload();
  };

  const emailValid = !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const saveEmail = () => {
    if (emailValid && (email || null) !== n.digestEmail) notif({ digestEmail: email || null });
  };

  return (
    <div className="notify-settings">
      <section className="ns-block">
        <h3>This device</h3>
        {!me || !config ? (
          <p className="muted">Checking…</p>
        ) : !config.push ? (
          <p className="muted">Push isn’t set up on the server (VAPID keys are missing).</p>
        ) : me.state === 'needs-install' ? (
          <div className="ns-hint">
            <Icon name="warn" />
            <p>
              On iPhone and iPad, notifications only work from the installed app. In Safari, tap{' '}
              <strong>Share</strong> then <strong>Add to Home Screen</strong>, open Todontist from your Home
              Screen, and turn notifications on there (iOS 16.4 or later).
            </p>
          </div>
        ) : me.state === 'unsupported' ? (
          <p className="muted">This browser can’t receive push notifications. Use ntfy below instead.</p>
        ) : me.state === 'denied' ? (
          <p className="form-error">
            Notifications are blocked for this site. Allow them in the browser’s site settings, then come
            back.
          </p>
        ) : (
          <div className="ns-row">
            <span>
              {me.state === 'on' ? (
                <>
                  <Icon name="check" size={14} /> Push notifications are on for this browser.
                </>
              ) : (
                'Get reminders on this device even when Todontist is closed.'
              )}
            </span>
            <button
              type="button"
              className={`btn ${me.state === 'on' ? '' : 'btn-primary'}`}
              disabled={busy}
              onClick={toggleThisDevice}
            >
              {me.state === 'on' ? 'Turn off' : 'Turn on'}
            </button>
          </div>
        )}
        {error && <p className="form-error">{error}</p>}
        {isIos() && me?.state === 'on' && (
          <p className="muted small">
            iOS shows notifications without Complete and Snooze buttons; tap one to open the task.
          </p>
        )}
      </section>

      <section className="ns-block">
        <h3>Push</h3>
        <label className="check-row">
          <input type="checkbox" checked={n.push} onChange={(e) => notif({ push: e.target.checked })} />
          Send push notifications to my devices
        </label>
        {devices && devices.length > 0 && (
          <ul className="ns-devices">
            {devices.map((d) => (
              <li key={d.id}>
                <span className="ns-device">
                  <strong>{d.device || d.service}</strong>
                  <span className="muted small">
                    {since(d.lastUsedAt)}
                    {d.lastError ? ` · last error: ${d.lastError}` : ''}
                  </span>
                </span>
                <button
                  type="button"
                  className="link small danger"
                  onClick={async () => {
                    await removeDevice(d.id);
                    await reload();
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {devices && devices.length === 0 && <p className="muted small">No devices yet.</p>}
        {config?.push && devices && devices.length > 0 && (
          <button type="button" className="btn small" onClick={() => void test('push').then(reload)}>
            Send a test push
          </button>
        )}
      </section>

      <section className="ns-block">
        <h3>ntfy</h3>
        {config?.ntfy ? (
          <>
            <p className="muted small">
              A backup that works on any phone: install the free ntfy app and subscribe to this topic. Keep
              the topic private; anyone who knows it can read your reminders.
            </p>
            <div className="ns-row">
              <code className="ns-topic">{config.ntfy.subscribeUrl}</code>
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(config.ntfy!.subscribeUrl)
                    .then(() => showToast({ message: 'Topic link copied' }))
                }
              >
                <Icon name="copy" size={14} /> Copy
              </button>
            </div>
            <label className="check-row">
              <span>Send to ntfy</span>
              <select
                value={n.ntfy}
                onChange={(e) => notif({ ntfy: e.target.value as 'off' | 'fallback' | 'always' })}
              >
                <option value="fallback">Only when push didn’t reach a device</option>
                <option value="always">Always</option>
                <option value="off">Never</option>
              </select>
            </label>
            <button type="button" className="btn small" onClick={() => void test('ntfy')}>
              Send a test to ntfy
            </button>
          </>
        ) : (
          <p className="muted small">ntfy isn’t set up on the server (NTFY_TOPIC is empty).</p>
        )}
      </section>

      <section className="ns-block">
        <h3>Email</h3>
        {config?.email ? (
          <>
            <label className="field">
              <span>Send email to</span>
              <input
                type="email"
                value={email}
                placeholder="you@example.com"
                onChange={(e) => setEmail(e.target.value)}
                onBlur={saveEmail}
                onKeyDown={(e) => e.key === 'Enter' && saveEmail()}
              />
            </label>
            {!emailValid && <p className="form-error">That doesn’t look like an email address.</p>}
            <label className="check-row">
              <input
                type="checkbox"
                checked={n.emailReminders}
                disabled={!n.digestEmail}
                onChange={(e) => notif({ emailReminders: e.target.checked })}
              />
              Email every reminder too
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={n.dailyDigestEmail}
                disabled={!n.digestEmail}
                onChange={(e) => notif({ dailyDigestEmail: e.target.checked })}
              />
              Daily digest of today’s tasks (at the morning overview time, or 7:00)
            </label>
            <div className="check-row">
              <label className="ns-inline">
                <input
                  type="checkbox"
                  checked={n.weeklyDigestEmail}
                  disabled={!n.digestEmail}
                  onChange={(e) => notif({ weeklyDigestEmail: e.target.checked })}
                />
                Weekly summary on
              </label>
              <select
                aria-label="Weekly summary day"
                value={n.weeklyDigestDay}
                onChange={(e) => notif({ weeklyDigestDay: Number(e.target.value) })}
              >
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i + 1}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="btn small"
              disabled={!n.digestEmail}
              onClick={() => void test('email')}
            >
              Send a test email
            </button>
          </>
        ) : (
          <p className="muted small">Email isn’t set up on the server (SMTP_URL is empty).</p>
        )}
      </section>

      <section className="ns-block">
        <h3>Daily overview</h3>
        <TimeSetting
          label="Morning overview of today’s tasks"
          value={n.morningOverviewTime}
          fallback="08:00"
          onChange={(v) => notif({ morningOverviewTime: v })}
        />
        <TimeSetting
          label="Evening review of what’s done and left"
          value={n.eveningReviewTime}
          fallback="20:00"
          onChange={(v) => notif({ eveningReviewTime: v })}
        />
        <label className="check-row">
          <span>Default reminder for tasks with a time</span>
          <select
            value={s.autoReminderMinutes === null ? '' : String(s.autoReminderMinutes)}
            onChange={(e) =>
              patch({ autoReminderMinutes: e.target.value === '' ? null : Number(e.target.value) })
            }
          >
            {AUTO_REMINDER.map((o) => (
              <option key={o.label} value={o.v === null ? '' : String(o.v)}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </section>
    </div>
  );
}

function TimeSetting({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string | null;
  fallback: string;
  onChange: (v: string | null) => void;
}) {
  return (
    <div className="check-row">
      <label className="ns-inline">
        <input
          type="checkbox"
          checked={value !== null}
          onChange={(e) => onChange(e.target.checked ? fallback : null)}
        />
        {label}
      </label>
      <input
        type="time"
        aria-label={`${label} time`}
        value={value ?? fallback}
        disabled={value === null}
        onChange={(e) => e.target.value && onChange(e.target.value)}
      />
    </div>
  );
}

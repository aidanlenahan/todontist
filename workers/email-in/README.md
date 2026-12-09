# todontist-email-in

A Cloudflare Email Worker that turns incoming mail into Todontist tasks. Email Routing hands the message
to this Worker, which checks it and streams the raw RFC 822 bytes to the app:

```
POST $APP_URL/api/v1/inbound-email
Content-Type: message/rfc822
Authorization: Bearer $INBOUND_EMAIL_SECRET
X-Todontist-To: <envelope recipient, e.g. tasks+<token>@example.com>
X-Todontist-From: <envelope sender>
CF-Access-Client-Id / CF-Access-Client-Secret: Access service token
```

This folder is standalone. It is **not** part of the root pnpm workspace.

## What it does

| Case                                                                                 | Result                                                                  |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Sender not in `ALLOWED_SENDERS` (or list empty)                                      | permanent reject `Sender not allowed`, the app is not called            |
| `rawSize` > `MAX_BYTES` (default 10 MiB)                                             | permanent reject `Message too large`, the app is not called             |
| App 200 JSON `{taskId}`                                                              | accepted                                                                |
| App 404                                                                              | permanent reject `Unknown address`                                      |
| App 413                                                                              | permanent reject `Message too large`                                    |
| Other 4xx (not 401/403/408/429)                                                      | permanent reject                                                        |
| 401, 403, 3xx (secret or Access problem), 408, 429, 5xx, network error, non-JSON 200 | Worker throws, so the sending server gets a temporary error and retries |

Permanent rejects use `message.setReject()` (SMTP 5xx). For temporary problems the Worker throws. The
Cloudflare docs say to let the error propagate in that case so the sender retries. A misconfigured secret
or Access token therefore queues mail at the sender for a while. It does not bounce it straight away.

`ALLOWED_SENDERS` is compared with the envelope sender (`message.from`), case-insensitively. An entry
starting with `@` allows a whole domain (`@example.com`), but not its subdomains.

## Develop

```sh
cd workers/email-in
pnpm install --ignore-workspace
pnpm typecheck
pnpm test
```

To try it locally, put fake values in `.dev.vars` (it is gitignored):

```
INBOUND_EMAIL_SECRET=dev
ALLOWED_SENDERS=me@example.com
```

Then run `npx wrangler dev` and post a message to it:

```sh
curl -X POST 'http://localhost:8787/cdn-cgi/local/email' \
  --url-query 'from=me@example.com' --url-query 'to=tasks@example.com' \
  --data-raw $'Message-ID: <1@example.com>\r\nFrom: me@example.com\r\nTo: tasks@example.com\r\nSubject: Test task\r\n\r\nhello\r\n'
```

`APP_URL` in `wrangler.toml` points at production. To test against a local app, override it in `.dev.vars`.

## Deploy

1. Log in to Cloudflare: `npx wrangler login`. Wrangler picks the account. You can also set
   `CLOUDFLARE_ACCOUNT_ID` in your shell. No account id goes in this repo.
2. Deploy: `npx wrangler deploy`. No mail reaches the Worker until a routing rule points to it.
3. Set the secrets. Each command prompts for the value, and each new secret takes effect immediately:

   ```sh
   npx wrangler secret put INBOUND_EMAIL_SECRET     # same value as INBOUND_EMAIL_SECRET in deploy/.env
   npx wrangler secret put CF_ACCESS_CLIENT_ID      # Access service token client id
   npx wrangler secret put CF_ACCESS_CLIENT_SECRET  # Access service token client secret
   npx wrangler secret put ALLOWED_SENDERS          # e.g. me@example.com,other@example.com
   ```

   `ALLOWED_SENDERS` is a secret only to keep personal addresses out of git.

4. In the dashboard, go to **Email Routing** > **Routing rules** and create a rule
   `tasks@<your domain>` with the action **Send to a Worker** and the Worker `todontist-email-in`. In
   **Settings**, turn on **Subaddressing** so that `tasks+<token>@` matches the `tasks@` rule. If
   subaddressing is off, those messages go to the catch-all instead.
5. Send a test mail from an allowed address to the address the app shows. In the dashboard, check
   **Email Routing** > **Activity log** and the Worker's logs.

If you rename the Worker, routing rules that point to it break. Re-select the Worker in each rule.

## Access: service token vs. bypass

The app is behind Cloudflare Access, so the Worker needs a way through. The recommended setup is a
dedicated Access application for the path `<app host>/api/v1/inbound-email`, with one **Service Auth**
policy that includes only this Worker's service token. Access applies the more specific path, so this
application overrides the owner-only app for that one URL, and the token works nowhere else.

A **Bypass** policy on that path also works and needs no token. The cost is that the endpoint is then open
to the whole internet, with only the bearer secret protecting it.

# Self-hosting Todontist (Proxmox LXC + Cloudflare Tunnel + Access)

```
phone / desktop ──HTTPS──▶ Cloudflare edge ──Access login (Google · GitHub · email PIN)──▶
    Cloudflare Tunnel ◀──outbound only── cloudflared (LXC) ──▶ app:3000 (LXC, Docker network only)
```

Nothing listens on the LXC's public interfaces; `cloudflared` dials out to Cloudflare.
The app also verifies the Access JWT on every request, so it stays closed if the tunnel is ever misrouted.

## 1. Create the LXC (Proxmox host shell)

Ubuntu 24.04 template, unprivileged, with nesting + keyctl so Docker works inside:

```bash
pveam update && pveam download local ubuntu-24.04-standard_24.04-2_amd64.tar.zst
pct create 210 local:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst \
  --hostname todontist --unprivileged 1 --features nesting=1,keyctl=1 \
  --cores 2 --memory 2048 --swap 512 --rootfs local-lvm:16 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1 --start 1
```

(Adjust the ID, storage and bridge. Check `pveam available | grep ubuntu-24.04` for the exact template name.)
Optional: in the Proxmox firewall, drop all inbound to this CT except SSH from your LAN.

## 2. Prepare the container

```bash
pct enter 210
# copy deploy/lxc-setup.sh into the CT (or curl it from your repo), then:
bash lxc-setup.sh
```

It installs Docker Engine + Compose, unattended security upgrades, log rotation and sqlite3.

## 3. Cloudflare Tunnel

Zero Trust dashboard › **Networks › Tunnels › Create a tunnel** › _Cloudflared_ › name `todontist`.

- Copy the token from the install command into `deploy/.env` as `TUNNEL_TOKEN` (don't run the install command; cloudflared runs in Compose).
- **Public hostname**: `todont.alenahan.net` → Service `HTTP` → `app:3000`.

## 4. Cloudflare Access application

Zero Trust › **Access › Applications › Add › Self-hosted**:

- Name `Todontist`, domain `todont.alenahan.net` (whole host).
- **Session duration**: long (e.g. 1 month) so the installed PWA isn't sent back to the login page often.
- **Identity providers**: enable your existing Google, GitHub and One-time PIN presets.
- **Policy** `Owner` → Action _Allow_ → Include _Emails_: every address your three logins resolve to.
- Save, then copy the **Application Audience (AUD) tag** into `ACCESS_AUD`, and your team domain
  (`<team>.cloudflareaccess.com`) into `ACCESS_TEAM_DOMAIN`.
- Put the same emails in `ACCESS_ALLOWED_EMAILS` (the app checks them too).

Later phases will add path-specific Access applications for callers that can't log in:

| Path                               | Who calls it            | Access policy                           |
| ---------------------------------- | ----------------------- | --------------------------------------- |
| `/ical/*`                          | calendar apps           | Bypass (the URL carries a secret token) |
| `/api/inbound-email`               | Cloudflare Email Worker | Service Auth (service token)            |
| `/api/v1/*` from scripts/extension | your tools              | Service Auth (service token)            |

The PWA manifest is requested with `crossorigin="use-credentials"`, so it carries the Access cookie
and needs no bypass.

## 5. Deploy

```bash
git clone <your repo> /srv/todontist
cd /srv/todontist/deploy
cp .env.example .env && nano .env
mkdir -p data && chown 1000:1000 data
docker compose up -d --build
docker compose ps        # app should be "healthy", cloudflared "running"
docker compose logs -f
```

Open `https://todont.alenahan.net`: you should get the Access login, then see "Signed in as …".

Update: `git pull && docker compose up -d --build`.

## 6. Staging (optional)

Clone again to `/srv/todontist-staging`, give it its own `.env` (second tunnel or a second public hostname
`todont-staging.alenahan.net` on the same tunnel pointing to `todontist-staging-app-1:3000`), then
`docker compose -p todontist-staging up -d --build`.

## 7. Backups

Data lives in `deploy/data`: `todontist.db` (SQLite, WAL mode) and `uploads/`.

- The app takes a consistent online backup once a day into `deploy/data/backups/todontist-YYYY-MM-DD.db`
  and keeps the newest 21.
- These backups sit on the same disk, so also back up the CT itself (Proxmox `vzdump` schedule) or copy
  `deploy/data` off-box. Litestream streaming to Cloudflare R2 is planned.

Restore:

```bash
cd /srv/todontist/deploy
docker compose stop app
cp data/todontist.db data/todontist.db.before-restore
rm -f data/todontist.db-wal data/todontist.db-shm
cp data/backups/todontist-2026-12-01.db data/todontist.db
chown 1000:1000 data/todontist.db
docker compose start app
```

A client whose sync token is ahead of the restored database falls back to a full sync automatically. To be
sure every device sees the restored state, restore before making new changes, and force a full resync on each
device (a "Resync everything" button is planned for Phase 3).

## Troubleshooting

- **Docker fails in the CT** (`permission denied`, overlay errors): check that `features: nesting=1,keyctl=1`
  is set in `/etc/pve/lxc/210.conf`, then restart the CT.
- **401 from the app behind Access**: `ACCESS_AUD` or `ACCESS_TEAM_DOMAIN` is wrong, or the token belongs to
  another Access application.
- **403**: the email you logged in with isn't in `ACCESS_ALLOWED_EMAILS` (GitHub logins use your primary GitHub email).
- **App won't start**: `docker compose logs app` prints which setting is missing.

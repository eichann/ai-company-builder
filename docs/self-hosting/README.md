# Self-Hosting Guide

> **Language**: [日本語版はこちら](./README.ja.md)

This guide walks you through deploying AI Company Builder on your own server. By the end, you will have a fully working instance with HTTPS, user authentication, Git-based file sync, and an admin panel.

**Estimated time**: 30–60 minutes (assuming a fresh Ubuntu server).

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Prerequisites](#prerequisites)
- [Quick Start (5 Steps)](#quick-start-5-steps)
- [Detailed Setup Guide](#detailed-setup-guide)
  - [Step 1: Prepare the Server](#step-1-prepare-the-server)
  - [Step 2: Deploy the Application](#step-2-deploy-the-application)
  - [Step 3: Set Up the Reverse Proxy (Caddy)](#step-3-set-up-the-reverse-proxy-caddy)
  - [Step 4: Connect the Electron Client](#step-4-connect-the-electron-client)
  - [Step 5: Create Your First Company](#step-5-create-your-first-company)
- [Configuration Reference](#configuration-reference)
- [Security Hardening](#security-hardening)
- [Backup & Restore](#backup--restore)
- [Updating](#updating)
- [Troubleshooting](#troubleshooting)

---

## Architecture Overview

```
Internet
  │
  └── :443 → Caddy (automatic HTTPS via Let's Encrypt)
              ├── /api/*          → Docker: Hono API     (localhost:3001)
              ├── /api/git-http/* → Docker: Hono API     (Git Smart HTTP)
              └── /*              → Docker: Next.js Admin (localhost:3100)

Data:
  ./data/
  ├── app.sqlite       ← Application database (companies, members, departments)
  ├── auth.sqlite      ← Authentication database (users, sessions)
  └── repos/           ← Git bare repositories (one per company)
```

**How it works**: The Electron desktop app connects to your server entirely over **HTTPS**:
1. **REST API** — for authentication, company management, and API calls
2. **Git Smart HTTP** — for Git push/pull (file synchronization via `git http-backend`)

No SSH is required for Git operations. Users authenticate with their web login credentials — the session token is automatically passed to Git via `GIT_ASKPASS`.

Caddy handles TLS termination and routes HTTP traffic to the appropriate Docker container. Docker ports are bound to `127.0.0.1` only, so they are never directly exposed to the internet.

---

## Prerequisites

| Requirement | Minimum | Recommended | Why |
|-------------|---------|-------------|-----|
| **OS** | Ubuntu 22.04+ / Debian 12+ | Ubuntu 24.04 LTS | Tested and supported |
| **CPU** | 2 cores | 4 cores | Docker build + Next.js SSR |
| **RAM** | 2 GB | 4 GB | Docker + Node.js + SQLite |
| **Disk** | 20 GB | 50 GB+ | Git repos grow over time |
| **Domain** | Required | — | Caddy needs a domain for automatic HTTPS |
| **Ports** | 80, 443 | — | HTTP (redirect), HTTPS |

**Software that will be installed during setup:**
- Docker Engine 24+ and Docker Compose v2
- Caddy 2.x (web server / reverse proxy)

> **Note**: A static public IP address is required. Dynamic DNS may work but is not tested.

---

## Quick Start (5 Steps)

For experienced users who want to get running fast. Each step links to the detailed section below.

```bash
# 1. SSH into your server and create a deploy user
ssh root@your-server-ip
useradd -m -s /bin/bash -G sudo deploy
# ... (see Step 1 for full setup)

# 2. Clone the repo and configure
su - deploy
git clone https://github.com/eichann/ai-company-builder.git
cd ai-company-builder
cp docs/self-hosting/.env.example .env
sed -i "s|AUTH_SECRET=|AUTH_SECRET=$(openssl rand -hex 32)|" .env
# Edit .env with your domain

# 3. Build and start
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build

# 4. Set up Caddy for HTTPS
sudo apt install -y caddy
# Configure /etc/caddy/Caddyfile (see Step 3)
sudo systemctl reload caddy

# 5. Verify
curl https://your-domain.com/api/me
# Expected: {"error":"Unauthorized"}  ← This means the API is running!
```

---

## Detailed Setup Guide

### Step 1: Prepare the Server

#### 1.1 System Update

```bash
ssh root@your-server-ip
apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
```

#### 1.2 Create a Deploy User

Create a dedicated user to run the application. Never run Docker containers as root.

```bash
# Create user with sudo access
useradd -m -s /bin/bash -G sudo deploy

# Set up SSH key authentication (copy your public key)
mkdir -p /home/deploy/.ssh
cp ~/.ssh/authorized_keys /home/deploy/.ssh/
chown -R deploy:deploy /home/deploy/.ssh
chmod 700 /home/deploy/.ssh
chmod 600 /home/deploy/.ssh/authorized_keys

# Allow passwordless sudo (needed for Docker setup)
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/deploy
chmod 440 /etc/sudoers.d/deploy
```

Verify you can SSH in as `deploy`:

```bash
# From your local machine
ssh deploy@your-server-ip
```

#### 1.3 Harden SSH

```bash
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

> **What this does**: Disables root login and password-based authentication. Only SSH key authentication is allowed for server administration.

#### 1.4 Configure the Firewall

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp    # SSH (server administration only)
sudo ufw allow 80/tcp    # HTTP (Caddy redirect to HTTPS)
sudo ufw allow 443/tcp   # HTTPS (Caddy)
sudo ufw --force enable
```

> **Why port 22?** SSH is only used for server administration (not for Git). Git sync is entirely over HTTPS (port 443).

#### 1.5 Install Docker

```bash
# Install Docker using the official convenience script
curl -fsSL https://get.docker.com | sudo sh

# Add deploy user to docker group (avoids needing sudo for docker commands)
sudo usermod -aG docker deploy

# Apply group change (log out and back in, or run:)
newgrp docker
```

Verify:

```bash
docker --version
docker compose version
```

---

### Step 2: Deploy the Application

#### 2.1 Get the Source Code

```bash
# As the deploy user
cd ~
git clone https://github.com/eichann/ai-company-builder.git
cd ai-company-builder
```

> **WSL2 users**: Always clone into the WSL2 filesystem (e.g. `~/`), never under `/mnt/c/...`. The Windows-drive mount breaks SQLite locking, file watching (hot reload), and is much slower.

#### 2.2 Configure Environment Variables

```bash
# Copy the example environment file
cp docs/self-hosting/.env.example .env

# Generate a secure AUTH_SECRET (this signs user sessions)
sed -i "s|AUTH_SECRET=|AUTH_SECRET=$(openssl rand -hex 32)|" .env
```

Now edit `.env` with your values:

```bash
nano .env
```

Required changes:

```ini
# Your domain with https://
PUBLIC_URL=https://your-domain.com

# Environment mode (enables secure cookies)
NODE_ENV=production
```

> **AUTH_SECRET** is critical. If you change it after users have logged in, all existing sessions will be invalidated. Keep it safe.

#### 2.3 Create the Data Directory

```bash
mkdir -p data/repos
```

The api container never runs as root. It runs as uid/gid `ACB_UID`:`ACB_GID` (default
`1000:1000`), and that user must own `data/`. Check with `id -u; id -g` as the user who will
run the server: if both print `1000`, nothing to do. Otherwise either set `ACB_UID` / `ACB_GID`
in `.env` to those numbers, or hand the folder to 1000:

```bash
sudo chown -R 1000:1000 data
```

An existing installation that ran as root before (files under `data/` owned by root) needs this
`chown -R` once, with the containers stopped, before the first start of the new images.

#### 2.4 Build and Start

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build
```

This will take 2–5 minutes on first run (downloading base images and installing dependencies).

Verify:

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml ps
```

Test the API internally:

```bash
curl http://127.0.0.1:3001/api/me
```

Expected output: `{"error":"Unauthorized"}` — this confirms the API is running correctly.

---

### Step 3: Set Up the Reverse Proxy (Caddy)

Caddy serves two purposes:
1. **Automatic HTTPS** — obtains and renews Let's Encrypt certificates with zero configuration
2. **Reverse proxy** — routes `/api/*` to the API server and everything else to the admin panel

#### 3.1 Install Caddy

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

#### 3.2 Configure Caddy

```bash
sudo tee /etc/caddy/Caddyfile > /dev/null << 'EOF'
your-domain.com {
    # Browsers keep to https for this address (a year).
    header Strict-Transport-Security "max-age=31536000"

    handle /api/* {
        reverse_proxy localhost:3001
    }

    handle {
        reverse_proxy localhost:3100
    }
}
EOF
```

Replace `your-domain.com` with your actual domain.

> **Live notices to the desktop app**: the app keeps one long-lived connection to
> `/api/companies/<id>/me/events` (Server-Sent Events, a heartbeat every 25 s) so an
> administrator's emergency stop reaches it at once. Caddy's `reverse_proxy` passes event
> streams through unbuffered by itself. Do not put `encode` (compression) in front of `/api/*`,
> and keep any proxy or load balancer in front of Caddy at an idle timeout above 60 s. If the
> stream is cut anyway, the app still checks every 60 s.

#### 3.3 Point Your Domain to the Server

Before reloading Caddy, make sure your domain's DNS A record points to your server's IP:

| Type | Name | Value | TTL |
|------|------|-------|-----|
| A | @ | your-server-ip | 3600 |

#### 3.4 Start Caddy

```bash
sudo systemctl reload caddy
```

Caddy will automatically obtain a TLS certificate, set up HTTPS redirects, and renew certificates before they expire.

Verify:

```bash
curl -sI https://your-domain.com/api/me 2>&1 | head -5
```

Expected: `HTTP/2 401` — the API is running behind HTTPS.

> **Troubleshooting**: If the certificate fails, check: (1) DNS A record is correct, (2) ports 80 and 443 are open, (3) `sudo journalctl -u caddy --since '5 min ago'` for details.

---

### Step 4: Connect the Electron Client

1. Download the Electron app (or build from source: `cd client && pnpm install && pnpm build && npx electron-builder --mac`)
2. Launch the app
3. On first launch, enter your server URL: `https://your-domain.com`
4. Sign up to create the first admin account
5. The app handles Git authentication automatically — no SSH keys or tokens to configure

> **How Git auth works**: The app uses your web login session to authenticate Git operations. When you press "Sync", the app passes your session token to Git via `GIT_ASKPASS`. No additional setup is needed.

---

### Step 5: Create Your First Company

1. Log in to the admin panel at `https://your-domain.com`
2. Click **Create Company** — this will:
   - Create a company record in the database
   - Initialize a bare Git repository
   - Create default departments
3. Go to the company detail page and click **Create Invitation Link**
4. Share the invitation link with your team members

When team members open the invitation link, they can register a new account and join the company.
Someone who already has an account (for example in another company on this server) joins the same
way: they open the link while signed in and accept it. A company never adds an account directly.

The first company can be created by the first account of a fresh server. To create more companies
later, list the operators' user ids in `OPERATOR_USER_IDS` (see below; a signed-in operator sees
their id at `https://your-domain.com/api/me`) and restart the api service
(`docker compose up -d api`). Everyone else gets "only the server's operators can create a company".

---

## Configuration Reference

### Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `AUTH_SECRET` | **Yes** | — | Session signing key. Generate with `openssl rand -hex 32`. |
| `PUBLIC_URL` | **Yes** | — | Your full domain URL (e.g., `https://example.com`). Used for CORS, cookies, and admin panel. |
| `NODE_ENV` | **Yes** | `development` | Set to `production` for secure cookies and HTTPS. |
| `PORT` | No | `3001` | API server port. |
| `DATA_DIR` | No | `./data` | Directory for SQLite databases. |
| `REPOS_DIR` | No | `${DATA_DIR}/repos` | Directory for Git bare repositories. |
| `BROKER_KEK_HOST_FILE` | No | — | Host path of the key broker's key-encryption key (mounted read-only into the api container as `BROKER_KEK_FILE`). Unset = the key broker ("API キー") is off. |
| `BROKER_KEK_SOURCE` | No | `file` | `kms`: the KEK is a key in AWS KMS, with `BROKER_KMS_KEY_ARN` and `BROKER_KMS_CREDENTIALS_HOST_FILE` (“Keeping the KEK in AWS KMS”). |
| `BROKER_TOKEN_TTL_MINUTES` | No | `30` | Lifetime (15–60 minutes) of the key broker's short-lived tokens. |
| `BROKER_MAX_REQUEST_MB` | No | `100` | Largest request body the key broker's relay (`/api/broker/…`) forwards. |
| `BROKER_UPSTREAM_TIMEOUT_SECONDS` | No | `600` | How long the relay waits for the provider's answer. |
| `BROKER_DAY_UTC_OFFSET_MINUTES` | No | `540` | Where the API keys' daily caps begin, in minutes east of UTC (540 = Japan). |
| `OPERATOR_USER_IDS` | No | — | Comma-separated user ids of the server operators: the only accounts that may create companies once the first company exists. |
| `COMPANY_CREATION_POLICY` | No | `operator` | Who may create companies. Only `operator` exists today; `approved` and `self_serve` are planned and refused at startup. |
| `BROKER_KEY_CHECK` | No | `on` | Check a key once when it is registered or replaced (one free, read-only request to the provider). `off` on a server without internet access (keys are saved unchecked). |
| `APP_DOWNLOAD_URL` | No | — | Where members download the desktop app (https only). Shown on the invitation page; without it the page tells them to get the app from who invited them. |
| `MIN_APP_VERSION` | No | — | The oldest desktop app the server still answers (e.g. `0.8.0`); older apps are told to update and can do nothing else. Unset = every app. Check each member's app version on the members page before setting it. |

### Key broker (optional)

The server can hold your company's API keys encrypted and give the AI only short-lived tokens.
The keys are encrypted with a key-encryption key (KEK) in a file on the host:

```bash
sudo install -d -m 700 /etc/acb
docker compose run --rm --no-deps --user 0:0 -v /etc/acb:/kek api \
  node --import tsx src/cli/generate-broker-kek.ts /kek/broker-kek
sudo chown 1000:1000 /etc/acb/broker-kek   # ACB_UID:ACB_GID; stays mode 600
echo 'BROKER_KEK_HOST_FILE=/etc/acb/broker-kek' >> .env
docker compose up -d api   # the log says "Key broker: on"
```

- Keep the file outside the checkout and outside `data/` (backups of `data/` must not contain
  it), owned by the api's uid (`ACB_UID`) with mode `600`, inside a root-only folder. The
  server refuses a file readable by group or others or inside `DATA_DIR`; a root-owned file
  is unreadable for it (the log says `cannot be opened (EACCES)` and the broker stays off).
- Store a copy of its contents in a password manager, off the server. Without it, every stored
  key is unreadable after a loss of the server.

#### Rotating the KEK

Do this when the KEK may have been exposed, or on your own schedule. Everything sealed with it
(API keys, webhook secrets, the Google and Slack connections' secrets and members' permissions)
moves to the new KEK; nobody has to register anything again.

```bash
( set -eu                                                       # any step failing stops here: nothing after it runs
  unset BROKER_KEK_HOST_FILE                                    # the value in .env decides, not one exported in the shell
  DC="docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml"
  OLD=$(grep '^BROKER_KEK_HOST_FILE=' .env | cut -d= -f2- | tr -d '"'"'"' ')
  NEW=/etc/acb/broker-kek-$(date +%Y%m%d)                       # a new name each time (the generator never overwrites)
  $DC run --rm --no-deps --user 0:0 -v /etc/acb:/kek api \
    node --import tsx src/cli/generate-broker-kek.ts "/kek/$(basename "$NEW")"
  sudo chown --reference="$OLD" "$NEW"                          # ACB_UID:ACB_GID, as the old one; mode 600
  $DC stop api                                                  # a running api knows only the old KEK
  sudo cp -a data "data.before-kek-rotation-$(date +%Y%m%d)"    # a backup (it still needs the old KEK)
  $DC run --rm --no-deps -v "$OLD:/run/kek/previous:ro" -v "$NEW:/run/kek/next:ro" api \
    node --import tsx src/cli/rotate-broker-kek.ts /run/kek/previous /run/kek/next
  sed -i "s|^BROKER_KEK_HOST_FILE=.*|BROKER_KEK_HOST_FILE=$NEW|" .env
  $DC up -d api                                                 # reached only after "0 failed"; the log names the new id
)
```

- Each file is mounted on its own, read-only: the api's user may not enter the root-only `/etc/acb`.
- Written for the production compose file (Step 2); with the root `docker-compose.yml`, drop
  `--project-directory . -f …` from `DC`.
- **If `rotate-broker-kek.ts` reports failures** (exit 1), `.env` and the api are left as they
  were, but some secrets are already under the new KEK: **do not start the api.** Keep both files
  and run that command again (`OLD` is still the file in `.env`, `NEW` today's
  `/etc/acb/broker-kek-<date>`), then the `sed` and `up` lines, once it says `0 failed` — a second
  run moves only what is left. If it keeps failing, put `data/` back from the backup and start on
  the old KEK. A failure before it (generating, stopping, the backup) moved nothing: fix the cause,
  start the api again if it was stopped, and delete a new KEK file it made before starting over.
- A member who was signing in with Google or Slack at that moment presses the button again.
- Store the new file's copy in the password manager. Keep the old one as long as you keep backups
  taken before the rotation (they open only with it); then destroy it.

#### Keeping the KEK in AWS KMS (optional)

With `BROKER_KEK_SOURCE=kms` the KEK is a key in [AWS KMS](https://docs.aws.amazon.com/kms/latest/developerguide/overview.html):
it cannot be copied off the server, each use is in the account's CloudTrail, and disabling it there
stops the stored keys from opening. The file stays the default, and nothing changes unless you set this.
The server asks KMS each time a secret is opened, so while KMS cannot be reached the stored keys cannot be used.

1. In AWS, create a symmetric encryption key (`ENCRYPT_DECRYPT`) and an IAM user for this server alone, with an
   access key and only this policy (the server's public address in `aws:SourceIp`):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["kms:Encrypt", "kms:Decrypt"],
       "Resource": "<the key's ARN>",
       "Condition": {
         "StringLike": { "kms:EncryptionContext:purpose": "acb-*" },
         "IpAddress": { "aws:SourceIp": "<server address>/32" }
       }
     }]
   }
   ```

2. Put the access key in a file with the same owner, mode and place rules as the KEK file:

   ```bash
   sudo install -m 600 -o 1000 -g 1000 /dev/null /etc/acb/broker-kms-credentials   # ACB_UID, ACB_GID
   sudo nano /etc/acb/broker-kms-credentials
   # AWS_ACCESS_KEY_ID=...
   # AWS_SECRET_ACCESS_KEY=...
   ```

3. Back up `data/`, then set these in `.env`, **leaving `BROKER_KEK_HOST_FILE` as it is** (the file still opens what it
   wrapped), and restart. The log says `Key broker: on` with `kek=kms:…`, and no `cannot be used now` line:

   ```bash
   # BROKER_KEK_SOURCE=kms
   # BROKER_KMS_KEY_ARN=arn:aws:kms:<region>:<account>:key/<key id>     (the full ARN, not an alias)
   # BROKER_KMS_CREDENTIALS_HOST_FILE=/etc/acb/broker-kms-credentials
   docker compose up -d api
   ```

4. Move what is stored, with the api running. It may be stopped and repeated; it ends with
   `Every stored secret is under kms:…` (exit 0) once each one was opened under the new KEK:

   ```bash
   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts --check   # counts only
   docker compose exec api node --import tsx src/cli/rewrap-broker-secrets.ts
   ```

5. At least 10 minutes after the restart in step 3, comment out `BROKER_KEK_HOST_FILE`, restart, and run `--check` once
   more. Delete the file from the server only when this last check passes too (a request under way during step 4 may have
   stored an old copy); if it does not, put `BROKER_KEK_HOST_FILE` back, restart and repeat step 4. Keep the file's copy in the password manager as long as you keep backups taken before the move.

**Back to the file**: configure both again with `BROKER_KEK_SOURCE=file`, restart, and run step 4: it ends with `under local:…`.
Do this **before** going back to a server version without this setting; such a version cannot open what KMS wrapped (nothing is lost:
it opens again on this version). Never schedule the KMS key's deletion while anything, a backup included, is under it: it cannot be undone.

### Ports

| Port | Service | Binding | Purpose |
|------|---------|---------|---------|
| 22 | SSH | Public | Server administration only |
| 80 | Caddy | Public | HTTP → HTTPS redirect |
| 443 | Caddy | Public | HTTPS (API + Git Smart HTTP + Admin panel) |
| 3001 | API (Hono) | 127.0.0.1 only | REST API + Git HTTP backend |
| 3100 | Admin (Next.js) | 127.0.0.1 only | Web admin panel |

### Databases

Both databases are SQLite files created automatically on first startup. No manual migration is needed.

| File | Purpose |
|------|---------|
| `data/app.sqlite` | Application data (companies, memberships, departments, invitations) |
| `data/auth.sqlite` | Authentication (users, sessions — managed by Better Auth) |

---

## Security Hardening

### Checklist

- [ ] SSH: Root login disabled, password authentication disabled
- [ ] Firewall: Only ports 22, 80, 443 open
- [ ] Docker: Ports bound to `127.0.0.1` (not `0.0.0.0`)
- [ ] Caddy: HTTPS with automatic certificate renewal
- [ ] `AUTH_SECRET`: Unique, randomly generated, at least 32 characters
- [ ] `NODE_ENV=production`: Enables secure cookies
- [ ] Containers: api and admin run as an unprivileged user with no capabilities
  (`cap_drop: [ALL]`, `no-new-privileges`) on a read-only root filesystem — keep those lines
  in the compose file; `data/` is owned by `ACB_UID` (step 2.3)
- [ ] No container gets the raw Docker socket (`/var/run/docker.sock`): it is root on the
  host. The repository's `docker-compose.yml` gives `autoheal` only a proxy that allows
  listing and restarting containers (`deploy/docker-api-proxy.cfg`)

### Optional but Recommended

**fail2ban** — Protects against SSH brute-force attacks:

```bash
sudo apt install -y fail2ban
sudo systemctl enable fail2ban
sudo systemctl start fail2ban
```

**Automatic security updates**:

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

---

## Backup & Restore

### What to Back Up

| Item | Path | Criticality |
|------|------|-------------|
| Application database | `data/app.sqlite` | **Critical** |
| Authentication database | `data/auth.sqlite` | **Critical** |
| Git repositories | `data/repos/` | **Critical** |
| Files held for members (if any) | `data/holding/` | **Critical** |
| Archives of deleted private folders (if any) | `data/backups/` | Important |
| Environment file | `.env` | **Critical** |
| Key broker KEK (if used) | e.g. `/etc/acb/broker-kek` | **Critical** — keep its copy in a password manager, never next to the database backups |

Older versions also kept working copies in `data/workdirs/`. Current versions no longer use
them; the directory needs no backup and can be deleted.

### Backup Script

```bash
#!/bin/bash
# backup.sh - Run daily via cron
set -euo pipefail   # stop at a failure: no "completed", and no older backup removed
BACKUP_DIR="/home/deploy/backups/$(date +%Y-%m-%d_%H%M%S)"
DATA_DIR="/home/deploy/ai-company-builder/data"

mkdir -p "$BACKUP_DIR"

# SQLite: Use .backup command for consistency (handles WAL mode correctly)
sqlite3 "$DATA_DIR/app.sqlite" ".backup '$BACKUP_DIR/app.sqlite'"
sqlite3 "$DATA_DIR/auth.sqlite" ".backup '$BACKUP_DIR/auth.sqlite'"

# Git repositories, and what is held or archived (if any)
for dir in repos holding backups; do
  if [ -d "$DATA_DIR/$dir" ]; then cp -a "$DATA_DIR/$dir" "$BACKUP_DIR/$dir"; fi
done

# Environment
cp /home/deploy/ai-company-builder/.env "$BACKUP_DIR/.env"

# Clean up backups older than 30 days
find /home/deploy/backups -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} +

echo "Backup completed: $BACKUP_DIR"
```

> **Important**: Do not use `cp` for SQLite files while the server is running. Always use `sqlite3 ... ".backup"` for reliable backups.

Set up automated daily backups:

```bash
chmod +x backup.sh
crontab -e
# Add: 0 3 * * * /home/deploy/ai-company-builder/backup.sh >> /home/deploy/backups/backup.log 2>&1
```

### Restore

```bash
cd ~/ai-company-builder
BACKUP=/path/to/backup   # the backup directory to restore
COMPOSE="docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml"

# The data in place is kept under another name; the backup goes into an empty data/. A failure stops here (nothing starts).
ls "$BACKUP/app.sqlite" "$BACKUP/auth.sqlite" "$BACKUP/repos" > /dev/null &&
  $COMPOSE down &&
  mv data "data.before-restore-$(date +%Y%m%d%H%M%S)" &&
  mkdir data &&
  cp -a "$BACKUP/." data/ &&
  rm -f data/.env &&
  $COMPOSE run --rm --no-deps api node --import tsx src/cli/company-archive.ts pause-after-restore --all &&
  $COMPOSE up -d
```

- **On a new server**, first put the backup's `.env` into the checkout and run `mkdir -p data`. With the key broker, its KEK file is needed too.
- If `pause-after-restore` stops because it cannot write, `data/` does not belong to `ACB_UID`: run the `chown` of step 2.3, then go on from the `$COMPOSE run …` line.
- `pause-after-restore --all` runs **before** the server starts. The restored data does not know what was sent outside, or which scheduled work was done, after the backup was taken: started as it is, it could send the same thing again. The command stops every company's scheduled work and AI, and tells the owners and admins.
- Once it runs, check what was already done in the outside services; then an owner or admin resumes the AI and the scheduled work.
- Keep `data.before-restore-…` until you have checked that everything is back.

---

## Updating

```bash
cd ~/ai-company-builder
git pull origin main
./backup.sh
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml up -d --build
curl -s https://your-domain.com/api/me
# Expected: {"error":"Unauthorized"}
```

Database migrations run automatically on startup (`CREATE TABLE IF NOT EXISTS`).

If a company added **states** to a standard type (`.acb/types/task.md` and the like): a company may add only
fields, links and actions that write them. A state it added, and an action that changes the standard fields or
states, are no longer used, and a record in such a state cannot be moved from the app. After updating, check with
(every company unless you name one; it reads only):

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml exec api \
  node --import tsx src/cli/type-extensions.ts
```

Records listed as `unused state <state> records <n>` can be used again once moved to a standard state. Each keeps
one line of history; no value changes and nobody is told. Take a backup first.

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml exec api \
  node --import tsx src/cli/type-extensions.ts --move <company id> task <added state> todo
```

To do it yourselves before updating, move those records back with the actions the company added.

Updating from a version whose api ran as root: stop the containers (`... down`), run
`sudo chown -R 1000:1000 data` (or your `ACB_UID:ACB_GID`) and, if you use the key broker,
`sudo chown 1000:1000 /etc/acb/broker-kek`, then start as above (step 2.3, "Key broker").

---

## Troubleshooting

### "Invalid origin" error when logging in

Make sure `PUBLIC_URL` in your `.env` matches the exact domain you're accessing (including `https://`). After changing, restart the API container.

### Caddy fails to obtain SSL certificate

1. **DNS not propagated**: `dig +short your-domain.com A` should return your server IP
2. **Ports blocked**: Ensure ports 80 and 443 are open in your firewall and cloud provider security group
3. **Check Caddy logs**: `sudo journalctl -u caddy --since '10 min ago' --no-pager`

### Docker containers keep restarting

```bash
docker compose --project-directory . -f docs/self-hosting/docker-compose.production.yml logs --tail=50 api
```

Common causes:
- Missing `AUTH_SECRET` in `.env`
- Data directory permissions: `data/` must belong to `ACB_UID`:`ACB_GID` (default
  `1000:1000`; `sudo chown -R 1000:1000 data`, step 2.3) — the log shows `EACCES` /
  `SQLITE_READONLY` / `attempt to write a readonly database` otherwise
- Port already in use

### Git sync fails from Electron client

Git sync uses HTTPS with session token authentication. Common issues:

1. **Session expired**: Log out and log back in to refresh the session
2. **CORS error**: Check `PUBLIC_URL` matches your domain exactly
3. **Certificate issue**: Ensure Caddy is running and HTTPS is working

### "useSecureCookies" error

If you previously ran the server over HTTP and switched to HTTPS, clear your browser cookies for the domain. Ensure `NODE_ENV=production` is set in your `.env`.

---

## Getting Help

- **Issues**: [GitHub Issues](https://github.com/eichann/ai-company-builder/issues)
- **Discussions**: [GitHub Discussions](https://github.com/eichann/ai-company-builder/discussions)

When reporting an issue, please include:
1. Your OS and Docker version
2. Relevant container logs (`docker compose logs --tail=50 api`)
3. Steps to reproduce the problem

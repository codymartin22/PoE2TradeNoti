# PoE 2 Trade History & Notification Discord Bot

Discord bot (**Node.js + `discord.js` v14 + MongoDB**) focused on two features for **Path of Exile 2**:
1. **Trade History (`/history`)**: Reads 100% from MongoDB (never hits PoE API). The Discord panel displays clean English fields (**Item Name**, **Sale Price**, **Sold Date**) while all detailed item stats/mods are rendered inside an attached high-DPI **PoE 2 Item Card PNG**.
2. **New Sold Item Notifications (`/notify`)**: Polls the PoE 2 Trade History API every **15 minutes**, reads `X-Rate-Limit-*` / `X-Rate-Limit-*-State` headers (persisting cooldown state in MongoDB across restarts), saves newly sold items to MongoDB, tags selected users/roles, and attaches the rendered PoE 2 Item Card PNG.

## Setup

```bash
npm install
copy .env.example .env
```

Fill in `.env` (`DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `MONGODB_URI`, `POE_HISTORY_API_URL`, `POE_COOKIE`), then run:

```bash
npm start
```

## Slash Commands

| Command | Description |
| --- | --- |
| `/history [limit] [search]` | Browse sold item history from MongoDB (`search` matches name, rarity, or currency) |
| `/notify channel [target]` | Lock bot & notifications strictly to this channel |
| `/notify tag [user] [role]` | Add a user or role to mention |
| `/notify untag [user] [role]` | Remove a user/role (leave empty to clear all) |
| `/notify session <id>` | Update `POESESSID` cookie in MongoDB (Admin only) |
| `/notify toggle` | Toggle automatic 15-minute polling ON / OFF |
| `/notify status` | View channel, mentions, MongoDB count, session status, and `X-Rate-Limit` |
| `/notify test` | Send a test notification from MongoDB |
| `/help` | Show all available commands |

## Docker Build & Push

> `.dockerignore` automatically excludes `.env` so tokens, cookies, and MongoDB credentials are never baked into the image.

### 1. Build image
```bash
docker build -t <your-registry-user>/poe2-discord-bot:latest .
```

### 2. Push to Remote Registry
**Docker Hub:**
```bash
docker login
docker push <your-registry-user>/poe2-discord-bot:latest
```

**GitHub Container Registry (GHCR):**
```bash
docker login ghcr.io -u <github-username>
docker tag <your-registry-user>/poe2-discord-bot:latest ghcr.io/<github-username>/poe2-discord-bot:latest
docker push ghcr.io/<github-username>/poe2-discord-bot:latest
```

### 3. Run on Server / VPS
```bash
docker run -d --name poe2-discord-bot --restart unless-stopped --env-file .env <your-registry-user>/poe2-discord-bot:latest
```

Or with Docker Compose (pulls the remote image without building on the server):
```bash
docker compose pull
docker compose up -d
```

## HTTP Ingest API (GitHub Actions / External Push)

Enable in `.env`:
```env
POLLING_ENABLED=false
INGEST_API_ENABLED=true
INGEST_API_PORT=3000
INGEST_API_SECRET=your_strong_random_secret_here
```

Endpoints:
- `GET /health` — Health check (`mongoConnected`, `botReady`).
- `POST /api/trade/ingest` — Accepts PoE 2 trade history JSON (`{ "result": [...] }` or `[...]`), deduplicates & saves to MongoDB, and sends Discord notifications with item cards for new sales.
  - Auth header: `Authorization: Bearer <INGEST_API_SECRET>` (or `X-API-Key: <INGEST_API_SECRET>`).
  - Optional query param: `?notify=false` to insert/seed without sending Discord notifications.

Example `curl`:
```bash
curl -X POST "https://your-bot-host/api/trade/ingest" \
  -H "Authorization: Bearer $INGEST_API_SECRET" \
  -H "Content-Type: application/json" \
  -d @trade-history.json
```

See the ready-to-use GitHub Actions workflow template at `.github/workflows/ingest-trade-history.yml`.

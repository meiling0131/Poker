# Deploying Surpr!se Poker (Google Cloud Run + Firestore)

One Node.js 22 service on Google Cloud Run (`server/cloudrun.js`) serves the whole game:

- Static files from `dist/` (`/` serves `landing.html`, `/game` serves `index.html`, plus `css/`, `js/`, `fonts/`, `icons/`, `sounds/`)
- WebSocket tables (`/room/<CODE>` and `/solo`) and the room list (`/rooms`)
- Player accounts, chip ledger, stats, and leaderboard backed by Firestore Enterprise (`server/firestore-db.js`)
- Daily close at 23:55 Eastern and cleanup after 00:05 (`server/day.js`)

Live URL: https://surprise-poker.cloud.run

## 1. Prerequisites

- A Google Cloud project with **Cloud Run** and **Firestore Enterprise** enabled (free Starter Tier works out of the box)
- A named Firestore Enterprise database (default name: `verve-poker-db`)
- Security rules released from `firestore.rules` (all client access is denied because only the Cloud Run backend accesses Firestore via IAM):

```bash
gcloud alpha firebase security-rules release "cloud.firestore/verve-poker-db" \
  --source=firestore.rules \
  --project="<PROJECT_ID>" \
  --quiet
```

## 2. Build and deploy to Cloud Run

```bash
npm install
npm run check
npm run build
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy verve-poker \
  --project="<PROJECT_ID>" \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region=us-east1 --allow-unauthenticated \
  --max=1 --no-cpu-boost \
  --set-env-vars GOOGLE_CLOUD_PROJECT="<PROJECT_ID>",FIRESTORE_DATABASE_ID=verve-poker-db \
  --labels=managed-by=antigravity --quiet
```

Keep `--max=1` so all active WebSocket tables and the lobby run inside a single authoritative instance while state is written through to Firestore (`players`, `transactions`, `games`, `stats`, `day_state`, `staging`, `leaderboard`, and `do_storage`).

## 3. Custom `.cloud.run` domain

```bash
gcloud alpha run domain-mappings create \
  --service=verve-poker \
  --domain=surprise-poker.cloud.run \
  --project="<PROJECT_ID>" \
  --region=us-east1 \
  --quiet
```

Pages served from `*.cloud.run` or `*.run.app` automatically connect to their own origin (`js/net.js`). `SERVER_URL` in `js/config.js` is only used when the page is opened from another host (such as GitHub Pages).

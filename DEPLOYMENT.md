# Deployment: Firebase Hosting (frontend) + Render (backend) + Neon (PostgreSQL)

All three services are used on their free plans:

| Part | Service | Plan | Region |
|---|---|---|---|
| Frontend (static React build) | Firebase Hosting | Spark (no billing account) | global CDN |
| Backend (FastAPI) | Render Web Service, native Python runtime | Free | Singapore |
| Database | Neon PostgreSQL | Free | AWS Asia Pacific (Singapore), `aws-ap-southeast-1` |

Order: database, backend (first deploy seeds demo data), switch the backend start command,
frontend, then set the backend's `CORS_ORIGINS` to the Firebase origins.

Secrets (database URL, JWT secret, admin credentials) are entered only in the Render and Neon
dashboards. Never put them in a committed file. `.gitignore` excludes `.env` and `.env.*`
(except `.env.example`).

## 1. Database (Neon)

1. Create a Neon project on the Free plan in region **AWS Asia Pacific (Singapore)**.
2. On the project dashboard, open **Connect**, turn **Connection pooling off** (use the direct
   host, without `-pooler`), and copy the connection string. It looks like:
   `postgresql://<user>:<password>@ep-<id>.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
3. Keep the string in a password manager. The backend accepts it as-is: `postgres://` and
   `postgresql://` are rewritten to `postgresql+psycopg2://`, and `sslmode=require` is passed
   through to the driver.

## 2. Backend (Render Web Service, native Python runtime)

New > Web Service > connect the GitHub repository.

| Setting | Value |
|---|---|
| Branch | `feature/compact-visualizations-chart-download` |
| Region | Singapore |
| Root Directory | `backend` |
| Runtime | Python 3 |
| Build Command | `pip install -r requirements.txt` |
| Start Command (first deploy only) | `alembic upgrade head && python -m scripts.seed_demo_consumers && uvicorn app.main:app --host 0.0.0.0 --port $PORT` |
| Health Check Path | `/health` |
| Instance Type | Free |

Environment variables:

| Key | Value |
|---|---|
| `PYTHON_VERSION` | `3.13.3` (the version verified locally) |
| `ENVIRONMENT` | `production` |
| `DATABASE_URL` | Neon direct connection string from step 1 |
| `JWT_SECRET` | random, at least 32 characters: `python -c "import secrets;print(secrets.token_urlsafe(48))"` |
| `JWT_ALGORITHM` | `HS256` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `1440` |
| `ADMIN_EMAIL` | your admin email (the development default is rejected) |
| `ADMIN_PASSWORD` | at least 12 characters, not the development default |
| `ADMIN_NAME` | `System Administrator` |
| `CORS_ORIGINS` | `http://localhost:5173` for now; replaced in step 5 |
| `OMP_NUM_THREADS` | `1` |
| `OPENBLAS_NUM_THREADS` | `1` |
| `MKL_NUM_THREADS` | `1` |

The three `*_NUM_THREADS` variables stop numpy/scikit-learn from starting one math thread per
host CPU on an instance that only has 0.1 CPU and 512 MB RAM.

Notes:

- Render sets `RENDER=true`, which the backend treats as production. In production it refuses
  to start if `JWT_SECRET`, `ADMIN_EMAIL` or `ADMIN_PASSWORD` are left at development values,
  or if `DATABASE_URL` points at the docker-compose host.
- The admin password is set only when the admin user is first created. Changing
  `ADMIN_PASSWORD` later does not change an existing admin's password.
- `backend/Dockerfile` is for local docker-compose use only; it is not used by this deployment.

### First deploy: seed once

The first deploy runs migrations, then seeds the five demo consumers (`10023456781` to
`10023456785`, 8,784 hourly readings each, 43,920 rows) and the admin user, then starts the
server. Expect this deploy to take longer than later ones.

Check the deploy logs for:

- `[bootstrap] Created admin user: ...`
- `[seed] Created 1002345678X (...) with 8,784 readings.` for each of the five consumers
- `[seed] Done.`

Then open `https://<service>.onrender.com/health`; it returns `{"status":"ok"}`.

Recommended: in Neon, take a manual snapshot of the branch now (the Free plan allows one).

## 3. Backend: remove the seed from the start command

After the seed has succeeded once, change **Settings > Start Command** to:

```
alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT
```

Save; Render redeploys. Migrations stay in the start command (they are idempotent). The admin
user is still ensured by the backend's startup hook.

To re-run the seed later (for example after a database reset), temporarily put the first-deploy
start command back, deploy once, then remove it again. The seed is idempotent: it creates
missing demo consumers, refreshes stale demo readings and never deletes users, datasets,
analyses or reports.

## 4. Frontend (Firebase Hosting, Spark plan)

Do not enable Cloud Functions, Firestore or any other Firebase product, and do not add a
billing account.

One-time setup:

```powershell
npm install -g firebase-tools
firebase login
```

Create the Firebase project in the console. Then add `frontend/.firebaserc` with the project ID:

```json
{ "projects": { "default": "<firebase-project-id>" } }
```

Build and deploy from `frontend/`. `VITE_API_BASE_URL` is compiled into the build; if it is
missing the site calls `http://localhost:8000` and every request fails.

```powershell
cd frontend
$env:VITE_API_BASE_URL = "https://<service>.onrender.com"   # no trailing slash
npm ci
npm run build
firebase deploy --only hosting
```

Alternatively put `VITE_API_BASE_URL=...` in `frontend/.env.production.local` (gitignored).

`frontend/firebase.json`:

- serves `dist/`;
- rewrites every path to `/index.html` so React Router routes (`/dashboard`, `/admin/users`,
  `/analysis/<id>/results`) survive a refresh;
- sends `Cache-Control: no-cache` for HTML and `public, max-age=31536000, immutable` for the
  content-hashed files under `/assets/`.

`frontend/public/_redirects` is only used by Netlify; Firebase ignores it.

## 5. Backend: allow the Firebase origins

On Render set:

```
CORS_ORIGINS=https://<firebase-project-id>.web.app,https://<firebase-project-id>.firebaseapp.com
```

Add any custom domain to the same comma-separated list. Wildcards are not supported.

## 6. Verify

1. `https://<service>.onrender.com/health` returns `{"status":"ok"}`.
2. Open the Firebase site; the browser console shows no CORS errors.
3. Refresh `/dashboard`, `/admin/users` and `/analysis/<id>/results` directly; none returns 404.
4. Register a user, verify consumer `10023456781`, run an analysis with all three models.
5. Upload a CSV dataset and run an analysis; export a PDF report.
6. Log in with the admin account; it lands on `/admin`. A normal user's token gets `403` from
   `/api/admin/dashboard`.
7. Watch Render's memory graph during an analysis.

## Free-tier limitations

| Service | Limit | Effect on ECAD |
|---|---|---|
| Render Free | 0.1 CPU, 512 MB RAM, one instance | An 8,784-row analysis with all three models peaked at about 210 MB locally, so memory fits; on 0.1 CPU it runs much slower than locally and blocks other requests while it runs. |
| Render Free | Spins down after 15 min idle; about 1 min to spin up | The first request after idle waits for spin-up plus `alembic upgrade head`. |
| Render Free | Ephemeral filesystem, no shell, no one-off jobs | All data is in PostgreSQL. Seeding runs through the start command (step 2). |
| Render Free | 750 instance hours per workspace per month | Enough for one service. |
| Neon Free | 1 GB storage per project | Each analysis stores about 0.9 MB (results JSON plus anomaly rows); each uploaded dataset stores its cleaned rows as JSON. No automatic cleanup exists. |
| Neon Free | 100 CU-hours per project per month; scales to zero after 5 min | The first query after idle is slower; `pool_pre_ping` replaces dropped connections. |
| Neon Free | 5 GB public network transfer per project | Each results view reads the stored results JSON (about 0.8 MB for 8,784 rows). |
| Neon Free | 6-hour restore window, 1 manual snapshot | Take the snapshot after the first seed. |
| Firebase Spark | 10 GB storage, 360 MB/day transfer | The build is about 1.8 MB uncompressed. |

## Rollback

- Render: Events > roll back to one of the two most recent previous deploys.
- Firebase: Hosting > Release history > roll back.
- Neon: restore from the manual snapshot or within the 6-hour restore window.

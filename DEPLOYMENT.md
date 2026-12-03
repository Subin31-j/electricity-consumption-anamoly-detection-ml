# Deployment: Firebase Hosting (frontend) + Render (backend) + Neon (PostgreSQL)

All three services are used on their free plans:

| Part | Service | Plan | Region | Resource |
|---|---|---|---|---|
| Frontend (static React build) | Firebase Hosting | Spark (no billing account) | global CDN | project and site `electronzo`, `https://electronzo.web.app` |
| Backend (FastAPI) | Render Web Service, native Python runtime | Free | Singapore | project `electronzo`, service `electronzo-api` |
| Database | Neon PostgreSQL | Free | AWS Asia Pacific (Singapore), `aws-ap-southeast-1` | project `electronzo-sg` (`jolly-breeze-20191232`), branch `main`, database `neondb`, PostgreSQL 17 |

Order:

1. Neon: get the direct connection string.
2. Local machine: run the migration and the one-time demo seed against Neon.
3. Render: create the backend (its start command never runs the seed).
4. Firebase: build with the Render URL and deploy Hosting.
5. Verify.

Secrets (database URL, JWT secret, admin credentials) are entered only in the Render dashboard
and in the local, gitignored `backend/.env.neon` file. Never put them in a committed file or
paste them into chat or logs. `.gitignore` excludes `.env` and `.env.*` (except `.env.example`).

## 1. Database (Neon)

1. Use the Neon project `electronzo-sg` (ID `jolly-breeze-20191232`, organization
   `org-dark-bird-31277123`, Free plan) and its default branch `main`. The project is in
   **AWS Asia Pacific (Singapore)**, `aws-ap-southeast-1`, runs PostgreSQL 17, and has the
   database `neondb` owned by `neondb_owner`.
2. On the project dashboard, open **Connect**, select the `main` branch and the `neondb`
   database, turn **Connection pooling off** (use the direct host, without `-pooler`), and
   copy the connection string. Alternatively run, in your own terminal (it prints the
   password, so not in a shared or recorded session):
   `npx neonctl@latest connection-string main --project-id jolly-breeze-20191232 --database-name neondb`
   It looks like:
   `postgresql://<user>:<password>@ep-<id>.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
   (it may also end with `&channel_binding=require`; keep it).
3. Keep the string in a password manager. The backend accepts it as-is: `postgres://` and
   `postgresql://` are rewritten to `postgresql+psycopg2://`, and `sslmode` /
   `channel_binding` are passed through to the driver (psycopg2-binary 2.9.10 bundles
   libpq 16).

## 2. Migration and one-time demo seed (from the local machine)

Render's free plan has no shell and no one-off jobs, so the schema and demo data are created
once from the local machine. This also keeps the slow seed out of Render's start command.

### 2.1 Create `backend/.env.neon` (gitignored)

Create the file yourself in an editor. Do not paste its values into chat or a terminal.

```
ENVIRONMENT=production
DATABASE_URL=<Neon direct connection string from step 1>
JWT_SECRET=<random value, at least 32 characters>
ADMIN_EMAIL=<production admin email>
ADMIN_PASSWORD=<production admin password, at least 12 characters>
ADMIN_NAME=System Administrator
```

- Use **the same `ADMIN_EMAIL` and `ADMIN_PASSWORD` you will set on Render.** The admin
  password is set only when the admin user is first created, and the seed creates it here.
- `ENVIRONMENT=production` makes the backend refuse development defaults. This matters
  because any key missing from `.env.neon` would otherwise fall back to `backend/.env`, which
  holds the local development admin credentials.
- `JWT_SECRET` is required by the production configuration check; the seed does not use it.
- Check the file is ignored: `git check-ignore backend/.env.neon` prints the path.

### 2.2 Run the migration and seed

From `backend/` in PowerShell. The values are loaded into this PowerShell session only and are
never printed:

```powershell
$neonVars = Get-Content .env.neon | Where-Object { $_ -match '^\s*[A-Z_]+=' }
foreach ($line in $neonVars) { $k, $v = $line -split '=', 2; Set-Item "Env:$($k.Trim())" $v.Trim() }
if ($env:DATABASE_URL -notmatch '\.neon\.tech/') { throw 'DATABASE_URL in .env.neon is not a Neon URL' }

.venv\Scripts\python.exe -m alembic upgrade head
.venv\Scripts\python.exe -m scripts.seed_demo_consumers
```

Expected output:

- Alembic: `Running upgrade  -> 0001, Initial schema - all ECAD tables.`
- `[bootstrap] Created admin user: ...`
- `[seed] Created 1002345678X (...) with 8,784 readings.` for each of the five demo consumers
  (`10023456781` to `10023456785`, 43,920 readings in total)
- `[seed] Done.`

Then clear the variables from the session:

```powershell
foreach ($line in $neonVars) { Remove-Item "Env:$((($line -split '=', 2)[0]).Trim())" -ErrorAction SilentlyContinue }
```

Recommended: in Neon, take a manual snapshot of the `main` branch now (the Free plan
allows one).

The seed is idempotent: running it again creates only missing demo consumers, refreshes stale
demo readings and never deletes users, datasets, analyses or reports. Run it again only if the
demo data must be restored. After Render is configured, delete `backend/.env.neon` or keep its
values only in a password manager.

## 3. Backend (Render Web Service, native Python runtime)

New > Web Service > connect the GitHub repository, inside the Render project `electronzo`.

| Setting | Value |
|---|---|
| Name | `electronzo-api` |
| Branch | `feature/compact-visualizations-chart-download` |
| Region | Singapore |
| Root Directory | `backend` |
| Runtime | Python 3 |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port $PORT` |
| Health Check Path | `/health` |
| Instance Type | Free |

Environment variables (enter values in the Render dashboard only):

| Key | Value |
|---|---|
| `PYTHON_VERSION` | `3.13.3` (the version all pinned requirements were verified on) |
| `ENVIRONMENT` | `production` |
| `DATABASE_URL` | Neon direct connection string from step 1 |
| `JWT_SECRET` | new random value, at least 32 characters; generate it outside any shared log, e.g. `python -c "import secrets;print(secrets.token_urlsafe(48))"` in your own terminal |
| `JWT_ALGORITHM` | `HS256` |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `1440` |
| `ADMIN_EMAIL` | same as in `backend/.env.neon` |
| `ADMIN_PASSWORD` | same as in `backend/.env.neon` |
| `ADMIN_NAME` | `System Administrator` |
| `CORS_ORIGINS` | `https://electronzo.web.app,https://electronzo.firebaseapp.com` |
| `OMP_NUM_THREADS` | `1` |
| `OPENBLAS_NUM_THREADS` | `1` |
| `MKL_NUM_THREADS` | `1` |

Notes:

- The three `*_NUM_THREADS` variables stop numpy/scikit-learn from starting one math thread
  per host CPU on an instance that only has 0.1 CPU and 512 MB RAM.
- `CORS_ORIGINS` contains only the two Firebase origins. Add `http://localhost:5173` only if
  you deliberately test a local frontend against the production API. Wildcards are not
  supported; add any custom domain to the same comma-separated list.
- Render sets `RENDER=true`, which the backend treats as production. In production it refuses
  to start if `JWT_SECRET`, `ADMIN_EMAIL` or `ADMIN_PASSWORD` are left at development values,
  or if `DATABASE_URL` points at the docker-compose host.
- The start command runs `alembic upgrade head` on every start (idempotent) and never runs the
  seed. The backend's startup hook still ensures the admin user exists.
- Changing `ADMIN_PASSWORD` later does not change an existing admin's password.
- `backend/Dockerfile` is for local docker-compose use only; it is not used by this deployment.

After the first deploy, `https://electronzo-api.onrender.com/health` (or the URL Render
assigns) returns `{"status":"ok"}`.

## 4. Frontend (Firebase Hosting, Spark plan)

Do not enable Cloud Functions, Firestore or any other Firebase product, and do not add a
billing account.

The repository already contains:

- `frontend/.firebaserc`: default project `electronzo`;
- `frontend/firebase.json`:
  - serves `dist/` (that is, `frontend/dist`, the Vite build output);
  - rewrites every path to `/index.html` so React Router routes (`/dashboard`,
    `/admin/users`, `/analysis/<id>/results`) survive a refresh;
  - sends `Cache-Control: no-cache` for every path, then overrides it with
    `public, max-age=31536000, immutable` for the content-hashed files under `/assets/`
    (later header rules take precedence).

One-time setup:

```powershell
npm install -g firebase-tools
firebase login
```

Build and deploy from `frontend/`. `VITE_API_BASE_URL` is compiled into the build; if it is
missing the site calls `http://localhost:8000` and every request fails.

```powershell
cd frontend
firebase use            # prints: electronzo
$env:VITE_API_BASE_URL = "https://<render-service-url>"   # no trailing slash
npm ci
npm run build
Select-String -Path dist\assets\*.js -Pattern 'localhost:8000' -List   # must print nothing
firebase deploy --only hosting
```

Alternatively put `VITE_API_BASE_URL=...` in `frontend/.env.production.local` (gitignored).

After deploying, check the cache headers on the live site (the local Hosting emulator does
not send them, so they can only be confirmed live):

```powershell
curl.exe -sI https://electronzo.web.app/dashboard | Select-String cache-control           # no-cache
curl.exe -sI https://electronzo.web.app/assets/<file>.js | Select-String cache-control   # immutable
```

`frontend/public/_redirects` is only used by Netlify; Firebase ignores it.

## 5. Verify

1. `https://<render-service-url>/health` returns `{"status":"ok"}`.
2. Open `https://electronzo.web.app` and `https://electronzo.firebaseapp.com`; the browser
   console shows no CORS errors.
3. Refresh `/dashboard`, `/admin/users` and `/analysis/<id>/results` directly; none returns 404.
4. Register a user, verify consumer `10023456781`, run an analysis with all three models.
5. Upload a CSV dataset and run an analysis; export a PDF report.
6. Log in with the admin account; it lands on `/admin`. A normal user's token gets `403` from
   `/api/admin/dashboard`.
7. Watch Render's memory graph and the response time during an analysis.

## Free-tier limitations

| Service | Limit | Effect on ECAD |
|---|---|---|
| Render Free | 0.1 CPU, 512 MB RAM, one instance | An 8,784-row analysis with all three models peaked at about 210 MB locally, so memory fits; on 0.1 CPU it runs much slower than locally and blocks other requests while it runs. |
| Render Free | Spins down after 15 min idle; about 1 min to spin up | The first request after idle waits for spin-up plus `alembic upgrade head`. |
| Render Free | Ephemeral filesystem, no shell, no one-off jobs | All data is in PostgreSQL. The migration and seed run from the local machine (step 2). |
| Render Free | 750 instance hours per workspace per month | Enough for one service. |
| Neon Free | 1 GB storage per project | Each analysis stores about 0.9 MB (results JSON plus anomaly rows); each uploaded dataset stores its cleaned rows as JSON. No automatic cleanup exists. |
| Neon Free | 100 CU-hours per project per month; scales to zero after 5 min | The first query after idle is slower; `pool_pre_ping` replaces dropped connections. |
| Neon Free | 5 GB public network transfer per project | Each results view reads the stored results JSON (about 0.8 MB for 8,784 rows). |
| Neon Free | 6-hour restore window, 1 manual snapshot | Take the snapshot after the seed. |
| Firebase Spark | 10 GB storage, 360 MB/day transfer | The build is about 1.8 MB uncompressed. |

## Rollback

- Render: Events > roll back to one of the two most recent previous deploys.
- Firebase: Hosting > Release history > roll back.
- Neon: restore from the manual snapshot or within the 6-hour restore window.

# Deploying the interlock

Three free services, set up in this order:

```
 browser ──HTTPS──> console (Netlify) ──HTTPS + SSE──> API (Render) ──TLS──> MySQL (TiDB Cloud)
```

1. **TiDB Cloud** holds the database. The API needs its connection string.
2. **Render** runs the API (`backend/`, configured by `render.yaml`). The console needs its URL.
3. **Netlify** serves the console (`frontend/`, configured by `netlify.toml`).
4. Back on **Render**, allow the console's address (CORS).

The order matters because each piece needs an address from the one before it. Allow about 30 minutes.
All three sites let you sign up with GitHub.

## The three values you will set

| Variable | Set it in | Looks like |
|---|---|---|
| `DATABASE_URL` | Render → `interlock-api` → Environment | `mysql://2AbC3dEf.root:PASSWORD@gateway01.us-west-2.prod.aws.tidbcloud.com:4000/interlock` |
| `VITE_API_URL` | Netlify → Site configuration → Environment variables | `https://interlock-api.onrender.com` |
| `CORS_ORIGIN` | Render → `interlock-api` → Environment | `https://interlock-console.netlify.app` |

These go into the services' dashboards only. Never commit them or paste them into chats or issues. For local runs, `backend/.env` is ignored by git.

## 1. Database: TiDB Cloud

1. Sign in at [tidbcloud.com](https://tidbcloud.com) and create a **Starter** instance, the free plan.
2. Pick **AWS, Oregon (us-west-2)**. Every API request runs a database transaction, so the database has to sit in the same region as the API, and `render.yaml` says `region: oregon`.
   If you'd rather use Singapore or Frankfurt, choose it here and change `region:` in `render.yaml` to `singapore` or `frankfurt` to match. Commit and push that change before step 2.
3. Open the instance and click **Connect**. Copy the **host**, the **port** (4000) and the **user**, which looks like `2AbC3dEf.root`. Click **Generate password** and save the password somewhere safe, because it is shown only once.
4. Open the **SQL Editor** and run:

   ```sql
   CREATE DATABASE interlock;
   ```

   The API creates its own tables on first start. It doesn't create the database itself.
5. Put your `DATABASE_URL` together:

   ```
   mysql://USER:PASSWORD@HOST:4000/interlock
   ```

   TLS turns on automatically for `*.tidbcloud.com`, so nothing else is needed. If the password contains anything other than letters and digits, percent-encode those characters: `@` → `%40`, `#` → `%23`, `/` → `%2F`, `:` → `%3A`, `?` → `%3F`, `%` → `%25`.

### 1b. Optional, but worth it: try the database from your PC first

This catches a wrong password or host before Render is involved. It also runs the MySQL integration tests, which have never been run against a real database. Create `backend/.env`:

```
DATABASE_URL=mysql://USER:PASSWORD@HOST:4000/interlock
TEST_DATABASE_URL=mysql://USER:PASSWORD@HOST:4000/interlock_test
```

`TEST_DATABASE_URL` must point at a **different** database. The tests create it and wipe it on every run, and they refuse to start if it is the same database as `DATABASE_URL`.

```bash
cd backend
npm run migrate   # creates the tables: "applied migrations: 1" (later: "schema is up to date")
npm test          # 216 tests, the 10 MySQL integration tests now included
npm run dev       # the API on :8080, now on TiDB
```

Open <http://localhost:8080/api/health>: it should say `"store":"mysql"`. Stop the server with Ctrl+C.

Then put a `#` in front of the `DATABASE_URL` line in `backend/.env`. Only one API may run against a database at a time (README section 4). Once Render is up, a local `npm run dev` still pointing at TiDB would fight it over the same junctions. `TEST_DATABASE_URL` can stay, because the tests use their own database.

## 2. API: Render

1. Sign in at [render.com](https://render.com) with GitHub and let Render see the `industrial-corridor-interlock` repository.
2. Choose **New → Blueprint**, then pick the repository and the `main` branch. Render reads `render.yaml` and shows one service, `interlock-api` (Free, Oregon).
3. Render asks for the two values the Blueprint leaves out:
   - `DATABASE_URL`: paste the URL from step 1.
   - `CORS_ORIGIN`: leave it empty for now, which allows any origin. You'll set it in step 4. If Render insists on a value, enter `http://localhost:5173` for now.
4. Click **Deploy**. Render runs `npm ci && npm run build`, then `npm start`. The first deploy takes a few minutes. In **Logs**, success looks like this:

   ```
   applied migrations: 1
   interlock api listening on :10000 (mysql store, 1 junction)
   ```

   The first line appears only when the tables are new; it's missing if you already ran step 1b. If it says `memory store`, `DATABASE_URL` didn't arrive. See [Troubleshooting](#troubleshooting).
5. Copy the service URL from the top of the page, for example `https://interlock-api.onrender.com`. Render adds a suffix if the name is taken.
6. Check it in the browser:
   - `https://<your-api>/api/health` should return `{"status":"ok","store":"mysql",...}`
   - `https://<your-api>/api/docs` should show the Swagger UI. This is the API docs link to share.

## 3. Console: Netlify

1. In [app.netlify.com](https://app.netlify.com), choose **Add new site → Import an existing project → GitHub** and pick the repository.
2. The build settings come from `netlify.toml`: base directory `frontend`, build command `npm run build`, publish directory `frontend/dist`. Leave them as they are.
3. **Before the first deploy**, add the environment variable `VITE_API_URL`, set to the Render URL from step 2 (for example `https://interlock-api.onrender.com`).
   Vite writes this address into the JavaScript at build time. If you add or change it later, go to **Deploys → Trigger deploy → Clear cache and deploy site**.
4. Deploy, then copy the site address, for example `https://interlock-console.netlify.app`. You can rename it under **Site configuration → Change site name**. If you do, use the new name in step 4.

## 4. Connect them: CORS

On Render, open `interlock-api` → **Environment** and set:

```
CORS_ORIGIN=https://interlock-console.netlify.app
```

Use the exact address the console is served from: `https://`, no path. A trailing slash is fine. Save, and Render restarts the API. If you add a custom domain later, list both addresses separated by a comma.

## 5. Check the live system

Open the Netlify address and go through this list:

- [ ] The top bar shows **LIVE** and a running clock, and Junction A is drawn.
- [ ] **Send arrival**: a vehicle chip appears, and so does a new row in the audit log.
- [ ] **Run concurrent stress test**: all six checks say PASS.
- [ ] **+ Junction**: create `junction-b`, then reload the page. It is still there, because it now lives in MySQL.
- [ ] **Crash recovery**: on Render, use **Manual Deploy → Restart service**, or **Deploy latest commit**. The console shows BACKEND OFFLINE, then goes LIVE again by itself. The audit log gains an `ENGINE_RESTARTED` row, and junctions and queues are as they were.
- [ ] The browser's developer console shows no red CORS errors.

## How the free tiers behave

- **Render sleeps after 15 minutes without requests** and takes about a minute to wake up. Meanwhile the console shows its "API not reachable, retrying" screen, then loads by itself. Open the site a minute before you demo it or send the link. While a console tab is open it polls every 10 s, which keeps the API awake.
- Render gives 750 free hours per month. That's enough for this one service running all month.
- Render may restart free services at any time. Nothing is lost: state lives in MySQL, and every restart goes through the recovery described in README section 3. Each restart adds an `ENGINE_RESTARTED` row to the audit log.
- TiDB Starter's free allowance is far more than this app uses.

## Troubleshooting

| What you see | Cause | Fix |
|---|---|---|
| Console stuck on "API not reachable"; the browser console mentions **CORS** | `CORS_ORIGIN` doesn't match the console's address | Set it to the exact Netlify address (step 4) |
| Console requests go to `…netlify.app/api/…` and get 404 | `VITE_API_URL` wasn't set when the console was built | Set it, then **Clear cache and deploy site** |
| `/api/health` says `"store":"memory"` | `DATABASE_URL` isn't set on Render | Add it under Environment and save |
| Render log: `Access denied for user` | Wrong user or password | Generate a new password in TiDB and update `DATABASE_URL` |
| Render log: `Unknown database 'interlock'` | The database wasn't created | Run `CREATE DATABASE interlock;` in the TiDB SQL Editor |
| Render log: `ETIMEDOUT`, `ENOTFOUND` or `ECONNREFUSED` | Wrong host or port | Copy the host from TiDB's Connect dialog; the port is 4000 |
| Render log: `insecure transport` | TLS was turned off | Remove `DB_SSL` from the environment |
| Render build fails with `tsc: not found` | `NODE_ENV=production` skips the dev dependencies the build needs | Remove `NODE_ENV` from the environment |
| The first page load takes about a minute | The free instance was asleep | Expected; see above |

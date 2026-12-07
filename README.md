# Factory Traffic & Bay Interlock

Backend and operator console for a signal interlock that manages shared factory corridors used by forklifts, AGVs, trucks, employee vehicles and emergency vehicles. Junctions are created through configuration; Junction A is not special.

**Live**

| | |
|---|---|
| Operator console | https://interlockconsole.netlify.app |
| API | https://interlock-api.onrender.com |
| API docs (Swagger UI) | https://interlock-api.onrender.com/api/docs |
| OpenAPI document (Postman: Import → Link) | https://interlock-api.onrender.com/api/openapi.json |
| Health check | https://interlock-api.onrender.com/api/health |
| Source | https://github.com/rifff-fin/industrial-corridor-interlock |

The API runs on Render's free tier, which normally sleeps after 15 minutes without traffic. An UptimeRobot monitor requests `/api/health` every 5 minutes, so the API stays awake and the console connects straight away.

```
backend/
  src/domain/       state machine, scheduler and safety rules: plain TypeScript, no I/O
  src/engine/       per-junction actor, timers, persistence and controller ports
  src/persistence/  MySQL store and migrations
  src/controller/   simulated PLC (ACK / NACK / OFFLINE / delayed ACK / bad reports)
  src/api/          REST routes, request validation, SSE live stream, OpenAPI document
  tests/            unit, concurrency, crash-recovery, HTTP and randomized safety tests
  api.http          example requests for every endpoint
frontend/           operator console (React + Vite)
  src/api/          REST client and the SSE stream with its reconnect logic
  src/state/        one reducer for all server state, and the provider that feeds it
  src/components/   intersection view, control panels, stress test, audit log, junction form
  tests/            reducer, stress-test plan and form validation tests
render.yaml         Render blueprint for the API
netlify.toml        Netlify build settings for the console
docker-compose.yml  optional local MySQL 8.4
```

**Backend**

```bash
cd backend
npm install
npm run dev            # API on :8080, Swagger UI at /api/docs (in-memory store unless DATABASE_URL is set)
npm test               # 206 tests, about 6s (MySQL integration tests skip without a database)
npm run typecheck
SOAK_SEEDS=1000 SOAK_STEPS=600 npm test -- invariants   # longer randomized safety run
```

**Database.** Any MySQL 8 works, as does TiDB Cloud (MySQL-compatible; TLS switches on automatically).

```bash
docker compose up -d                 # optional local MySQL 8.4 (from the repo root)
cp backend/.env.example backend/.env # set DATABASE_URL
npm run migrate                      # in backend/
TEST_DATABASE_URL=mysql://root:interlock@127.0.0.1:3306/interlock_test npm test   # adds the MySQL integration tests
```

**Operator console** (with the backend running on :8080)

```bash
cd frontend
npm install
npm run dev            # http://localhost:5173; Vite proxies /api to :8080, so no CORS setup is needed
npm test               # 40 tests, no browser needed
npm run build          # production build in dist/; set VITE_API_URL to the API's address first
```

## API

Interactive docs are served at `/api/docs` (Swagger UI). The raw OpenAPI 3.1 document is at `/api/openapi.json`; Postman imports it directly (Import → Link). `backend/api.http` has a ready request for every endpoint.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/telemetry/events` | Vehicle arrived / cleared. Idempotent by `event_id` |
| `GET` | `/api/junctions` | All junctions with their current state |
| `POST` | `/api/junctions` | Create a junction from configuration (`201`, `Location` header) |
| `GET` | `/api/junctions/{id}` | Desired vs actual signals, stage, queues, waiting vehicles, scores, mode, fault |
| `POST` | `/api/junctions/{id}/commands` | `MANUAL_GREEN_REQUEST` or `RETURN_TO_AUTOMATIC`. There is no raw signal write |
| `GET` | `/api/junctions/{id}/history` | Audit log, newest first. Filters: `type` (comma list), `mode`, `direction`, `phase`, `since`, `until`; paging with `limit` (≤ 500) and `before_id` |
| `GET` | `/api/junctions/{id}/stream` | Server-Sent Events: a `snapshot` on connect and after every change, plus `audit` batches |
| `POST` | `/api/controller/ack` | Simulated PLC: inject `ACK`, `NACK` or `OFFLINE`, optionally delayed, for a specific command or the next one |
| `GET` / `PATCH` | `/api/controller/{id}` | Simulated PLC: device state; toggle auto-ACK and latency |
| `GET` | `/api/health` | Liveness, store kind, junction count, open streams |

**Responses.** Telemetry and operator commands answer with the engine's outcome and the junction's state after the commit:

```json
{ "status": "REJECTED", "code": "MANUAL_CONFLICT", "message": "op-shift-a holds a manual override for EW (41s left)", "junction": { "...": "..." } }
```

| HTTP | When |
|---|---|
| `202` | `APPLIED`: the input changed the junction (`QUEUED`, `MANUAL_ACCEPTED`, …) |
| `200` | `IGNORED`: nothing to do (`DUPLICATE_EVENT`, `STALE_SEQUENCE`, already automatic) |
| `400` | Payload doesn't match the schema (unknown fields are rejected too); `details` lists each bad field |
| `404` | Unknown junction or route |
| `409` | Rule refusal: `MANUAL_CONFLICT`, `EMERGENCY_ACTIVE`, `JUNCTION_FAULTED`, `CONTROLLER_OFFLINE`, `JUNCTION_EXISTS` |
| `422` | Valid shape but not valid here: `INVALID_DIRECTION` (no such approach), `INVALID_CONFIG` |
| `503` | Database unreachable (`STORE_UNAVAILABLE`); the input was not applied and can be retried with the same `event_id` |

Errors that never reach the engine use `{ "error": { "code", "message", "details"? } }`.

**Live updates.** The console subscribes to the SSE stream. The engine publishes after each commit, so a client never sees a state that isn't in the database. Every 15 s the stream sends a `ping` event, which keeps proxies from closing it and lets the console notice a connection that died without closing; `retry: 3000` makes browsers reconnect on their own, and every reconnect starts with a full snapshot, so a missed event can't leave the console stale.

**Configuration** (`backend/.env`, see `.env.example`):

| Variable | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `DATABASE_URL` | unset | `mysql://user:pass@host:port/db`. Unset means an in-memory store (demo only) |
| `DB_SSL` | auto | TLS is on automatically for `*.tidbcloud.com` |
| `MIGRATE_ON_BOOT` | `true` | Apply pending migrations at startup |
| `SEED_JUNCTION_A` | `true` | Create `junction-a` when the database has no junctions |
| `CORS_ORIGIN` | any | Comma-separated list of allowed console origins |
| `PLC_LATENCY_MS` | `150` | Simulated controller ACK latency |

## Operator console

React 19 and Vite, with no UI or state library. Everything the server sends goes through one reducer (`src/state/store.ts`), which is tested without a browser. The look is a plain control-room panel: grey, with colour reserved for signal lamps and alarms.

| Area | What it does |
|---|---|
| Top bar | A tab per junction with its mode, `+ Junction`, the live-link indicator and the server clock. The selected junction is kept in the URL (`#/junction-b`). |
| Intersection | Every approach has two signal heads: **CMD** is `desired_signals`, what the engine commanded; **FLD** is `actual_signals`, what the controller confirmed. A dashed amber frame marks an approach where they differ. Queued vehicles appear as chips by type; the centre shows the stage and the remaining clearance time. Missing arms (T-junctions) are drawn as "no approach". |
| State | Mode, stage, controller status, the command in flight, the manual override holder and expiry, and each phase's score with the formula |
| Waiting | Every waiting vehicle, with a button to send its `VEHICLE_CLEARED` |
| Concurrent stress test | One click sends five requests in the same tick: a truck, an emergency on the other axis, a conflicting manual green, the emergency event again, and a stale controller ACK. It then shows each HTTP response, the order the engine processed them in (from the audit log), and PASS/FAIL checks: one duplicate rejected, the junction in EMERGENCY with no manual hold, the stale ACK ignored, no invariant violated. |
| Traffic | Arrivals by vehicle type and approach, an emergency per approach, and five random arrivals at once |
| Operator | Manual green and return to automatic. When a button is disabled, the reason is shown next to it (emergency active, junction faulted, controller offline, …). |
| Controller (PLC) | ACK, NACK, go OFFLINE, delayed ACK, auto-ACK on/off, ACK latency |
| Audit log | Filters by event type, direction and mode, applied on the server. Live refresh, older pages, expandable row data. |
| New junction | A form with the same limits the API enforces; the API's 409/422 answers appear inline |

**Live updates.** The console keeps an SSE stream open for the selected junction and polls the junction list every 10 s. Every snapshot carries the junction's version, so an older one never overwrites a newer one, and a poll can't roll back what the stream already delivered.

**Loading, busy and error states.** Buttons show their own busy state and are disabled while their request is in flight. A new arrival appears as a faded chip until the engine confirms it. A rejected command shows the engine's reason in a banner, for example `409 MANUAL_CONFLICT: op-shift-a holds a manual override for EW (41s left)`. If the backend is unreachable at load, a boot screen keeps retrying. If the stream goes quiet for 35 s (the backend pings every 15 s) or a poll fails, the intersection is greyed out, an alarm banner says how old the shown state is, and the console reconnects with backoff. It returns to live on its own once the backend is back.

## Deployment

Live at the addresses at the top of this file. Three free tiers: TiDB Cloud for MySQL, Render for the API, Netlify for the console. Credentials go into each service's dashboard and are never committed.

1. **Database (TiDB Cloud).** Create a free Starter cluster in the same region as the API (`region: oregon` in `render.yaml`, so AWS Oregon), run `CREATE DATABASE interlock;` in its SQL editor, and copy the connection string as `mysql://USER:PASSWORD@HOST:4000/interlock`. TLS switches on by itself for `*.tidbcloud.com`, and the API applies its migrations at startup.
2. **API (Render).** New → Blueprint → this repository. `render.yaml` defines the `interlock-api` web service. Enter `DATABASE_URL` from step 1 when asked; `CORS_ORIGIN` can wait for step 4. Check that `https://<service>.onrender.com/api/health` answers with `"store": "mysql"`.
3. **Console (Netlify).** Add new site → import this repository; `netlify.toml` builds `frontend/`. Before the first deploy, set the site's environment variable `VITE_API_URL` to the Render URL. Vite bakes it into the build, so changing it later needs a redeploy.
4. **Lock CORS.** Set `CORS_ORIGIN` on Render to the Netlify URL, here `https://interlockconsole.netlify.app`.
5. **Keep the API awake.** A free UptimeRobot HTTP monitor requests `https://interlock-api.onrender.com/api/health` every 5 minutes. `/api/health` only reads memory, so the pings never touch the database.

The API keeps timers and SSE streams open, so it runs as a long-lived web service rather than serverless functions, and as a single instance (see [assumptions](#4-assumptions--questions--requirement-issues)). On its own, a free Render service sleeps after 15 minutes without traffic and takes about a minute to wake up; the UptimeRobot monitor keeps it from ever going idle that long. Keeping one service awake all month uses about 744 of the 750 free instance hours Render gives an account. If Render restarts the instance anyway (maintenance or a redeploy), the console shows its boot screen until the API answers, the audit log gains an `ENGINE_RESTARTED` entry, and the recovery path in [section 3](#3-crash-recovery-protocol) runs.

## 1. Architecture & concurrency strategy

**Domain** (`src/domain`). The whole junction lives in one pure function:

```ts
decide(state, input, now, config) -> { state, audit[], commands[], outcome, wakeAt }
```

`input` is a telemetry event, an operator command, controller feedback or a timer `TICK`. Time only comes in through `now`, so tests drive the clock directly and no test needs `sleep`. The state is plain JSON, which is also exactly what gets persisted.

**Engine** (`src/engine`). One `JunctionActor` per junction owns that junction's state and a promise-chain mailbox. Every input for the junction is serialized through it:

1. `decide()` on the current in-memory state
2. `store.commit()` writes the new state, its audit rows and the processed `event_id` in one transaction, guarded by `expectedVersion`
3. only then are controller commands sent and listeners notified
4. one `setTimeout` is re-armed for the earliest deadline (`wakeAt`); when it fires it queues a `TICK` like any other input

Inputs that arrive milliseconds apart therefore queue up instead of interleaving. Junctions don't share a lock, so A and B never block each other. The version check on commit is a second guard in case two processes ever point at the same database. Because commands go out only after the commit succeeds, a crash can never leave a command on the wire that the database doesn't know about.

No request handler ever waits on a stage timer. All clearance timing is deadline-based.

If `decide()` ever tries an illegal transition it throws `InvariantViolation`. The actor then commits a forced `FAIL_SAFE` instead and sends nothing. A test covers this by loading a deliberately corrupted state.

## 2. Scheduling & state machine

### Signal cycle

```
GREEN(p) --> YELLOW(p) --5s--> ALL_RED --2s--> GREEN(q)
```

These are the only legal moves (`isLegalTransition`). GREEN→GREEN, YELLOW→GREEN and GREEN→ALL_RED are refused. From an unknown state the only command allowed is `ALL_RED` (a resync).

The conflict check is stricter than "two greens": an axis on YELLOW is still clearing traffic, so neither axis may show GREEN or YELLOW while the other one does.

Stage timers start from the controller's ACK, not from when the command was sent, so a slow ACK can't shorten a yellow. Only one command is in flight per junction at a time.

### Scoring (AUTOMATIC mode)

```
score(phase) = 1.0 * queue
             + 2.0 * topPriority          TRUCK 3, FORKLIFT 2, EMPLOYEE_VEHICLE 1
             + 0.2 * oldestWaitSeconds    capped at 120 s
             + 1000 if oldestWait >= starvationMs (default 60 s)
```

`topPriority` is the highest weight in the queue rather than a sum, because a sum would count queue length twice. Emergency vehicles don't compete on score; they preempt.

While a phase is green, the scheduler checks these rules in order:

1. before `minGreenMs` (8 s): hold
2. nobody waiting on the other phase: hold (the junction rests in green)
3. `maxGreenMs` (40 s) reached: switch (`MAX_GREEN`)
4. the other phase is starving: switch (`STARVATION`)
5. the current phase is empty: switch (`GAP_OUT`)
6. the other phase's score is more than 2 points higher: switch (`HIGHER_DEMAND`)

The running phase's own starvation bonus is ignored in rule 6, because it is already being served. Ties go to the phase that has been without green the longest, then to fixed order. That makes the schedule deterministic for a given input sequence. Every decision is written to the audit log with the scores that produced it.

### Modes

Precedence from highest to lowest is `FAIL_SAFE` > `DEGRADED` > `EMERGENCY` > `MANUAL` > `AUTOMATIC`.

**Emergency.** An emergency arrival cuts the running green short, ignoring min green, and runs YELLOW → ALL_RED → GREEN for the emergency's approach. If that approach's own phase is already on YELLOW, it still completes ALL_RED first, never YELLOW→GREEN. The green is held past max green until the vehicle sends `VEHICLE_CLEARED`. Two emergencies on conflicting approaches are served first come, first served.

**Manual override policy**

| Situation | Policy |
|---|---|
| Request with no override active | Accepted. Lasts 60 s by default (5 s to 5 min). Clearance still applies. |
| Same phase requested again (any operator) | Expiry extended |
| Different phase, same operator | Retargeted |
| Different phase, different operator | Rejected `409 MANUAL_CONFLICT`. The holder keeps it until expiry or release. |
| `RETURN_TO_AUTOMATIC` (any operator) | Releases the override immediately; handing back to automatic is always safe |
| Expiry reached | Back to AUTOMATIC on its own (`MANUAL_EXPIRED`) |
| EMERGENCY arrives during MANUAL | The override is cancelled, not suspended. After the emergency clears the junction returns to AUTOMATIC, and the operator re-requests if still needed. |
| Request during EMERGENCY / DEGRADED / FAIL_SAFE | Rejected |

Every rejection is audited.

### Desired vs actual state

`desired` is what the engine last commanded. `actual` is what the controller last confirmed, and it is `null` when unknown.

| Controller behaviour | Result |
|---|---|
| ACK | `actual = target`; the stage timer starts |
| ACK whose `reported_signals` differ from the target | `STATE_DIVERGENCE` → DEGRADED |
| Report showing conflicting movements | FAIL_SAFE immediately |
| NACK | DEGRADED. `actual` is still known, so the engine winds down GREEN → YELLOW → ALL_RED and holds. |
| No ACK within `ackTimeoutMs` (3 s) | DEGRADED, `actual = UNKNOWN`. No further commands, because sequencing from an unknown state isn't safe. |
| Late ACK while still blind | `actual` is learned again and the wind-down continues |
| Late ACK after something newer was sent or confirmed | Ignored; it describes the past |
| OFFLINE | FAIL_SAFE: commands stop and the controller's local all-red fallback is assumed |
| Any fault while already DEGRADED | Escalates to FAIL_SAFE |

Recovery takes an operator `RETURN_TO_AUTOMATIC` once the controller is online again. The engine drives to a confirmed ALL_RED (resyncing if `actual` is unknown), holds it for 2 s, then resumes. If an emergency vehicle waited during the outage, it resumes straight into EMERGENCY.

## 3. Crash recovery protocol

### What is stored

| Table | Contents |
|---|---|
| `junctions` | id, name and config (JSON) |
| `junction_state` | The full state snapshot (JSON) the engine restores from, plus projected columns for anyone querying the DB: `version`, `mode`, `desired_state`, `actual_state`, `controller_status`, `pending_command_id`, and `queue_north/south/east/west`. The queue columns are `INT UNSIGNED`, so the database itself refuses a negative count. |
| `audit_log` | Append-only. The application only ever INSERTs and SELECTs. |
| `processed_events` | `event_id` primary key, used for deduplication across all junctions |

Every change is one transaction:

1. insert the `event_id` (telemetry only); a duplicate key aborts everything
2. `UPDATE junction_state ... WHERE junction_id = ? AND version = ?`; zero rows means `VersionConflictError`
3. insert the audit rows
4. `COMMIT`, and only then send commands to the controller

Stage, ACK and manual-override deadlines are absolute timestamps inside the snapshot. Nothing about timing lives only in memory.

### Restart

On boot every junction is loaded and gets a `RESTORE` input before anything else. It writes an `ENGINE_RESTARTED` audit row describing the state it came back in, then:

| Killed... | In the database | What happens on restart |
|---|---|---|
| before the commit | the previous state; the event id isn't recorded | The client never got a 2xx and retries. The retry is processed normally, because ingestion is idempotent by `event_id`. |
| after the commit, with a command unconfirmed | `pending` with its command id and an old deadline | The same command id is resent with a fresh deadline. Command ids are idempotent at the controller: if it already executed, it just ACKs again. If it stays silent, the normal timeout moves the junction to DEGRADED. |
| mid-YELLOW or mid-ALL_RED (confirmed, nothing pending) | `actual` and `actualSince` | Deadlines are absolute. A yellow that ran out during the outage moves to ALL_RED immediately; otherwise it finishes its remaining time. Clearances only ever get longer, never shorter. |
| during a manual override | `manual.expiresAt` | Resumes, or expires on the first tick if its time has passed |
| in DEGRADED or FAIL_SAFE | mode and fault | Stays faulted. Recovery is the normal operator procedure. |

After `RESTORE`, each controller is asked for a status report. If the field disagrees with the stored `actual` (for example, a PLC that dropped into its own all-red fallback during a long outage), the report path raises `STATE_DIVERGENCE` and the junction goes DEGRADED. The stored state is never assumed to be the truth once the field says otherwise.

Covered by `tests/recovery.test.ts` (kill with a command in flight, kill mid-yellow, queues/mode/audit/event ids surviving, status check) and `tests/integration/mysql.test.ts` (the same against TiDB Cloud with a fresh connection pool, passing). The randomized safety test also restarts the engine at random points.

## 4. Assumptions / questions / requirement issues

- **Telemetry needs `junction_id` and `direction`.** The spec's field list doesn't include them, but an event can't be queued without them.
- **`sequence_no` is per vehicle.** An event at or below the vehicle's last seen sequence is stale and ignored. A `VEHICLE_CLEARED` for a vehicle never seen leaves a tombstone, so its late `VEHICLE_ARRIVED` is recognised as stale instead of creating a phantom queue entry. Tombstones are pruned after 10 minutes.
- **Waiting time uses the server clock**, not the device `timestamp`, which is kept for the audit log only. A sensor with a skewed clock can't fake starvation.
- **Every junction needs at least one approach on each axis.** T-junctions are supported, but a junction with only N/S has nothing to interlock.
- **Yellow (5 s) and all-red (2 s) are fixed constants**, not per-junction config, because they are safety values from the spec. Green timings are configurable per junction.
- **Resync to ALL_RED from an unknown state** assumes the field controller runs its own all-red fallback or conflict monitor when it loses the central link, which is standard for real signal controllers.
- **The PLC simulator runs inside the backend process.** In production it would be a separate adapter, for example Modbus or OPC UA, talking to a real controller. One consequence: in this demo the "PLC" restarts with the backend, so it has no lamp state to report until it receives its first command.
- **One API instance owns the junctions.** Each junction's actor lives in a single process. A second instance pointed at the same database can't corrupt state, because the version check rejects its stale writes, but whichever instance falls behind would have every write for that junction refused until it restarts and reloads. Running more than one would need per-junction ownership, for example a lease row per junction.
- **Controller command ids are idempotent:** executing the same command again is a no-op plus a fresh ACK. Resending after a restart depends on this.
- **Audit immutability is enforced by the application and by grants, not by triggers.** The app user should only have `INSERT, SELECT` on `audit_log`. Triggers are avoided so the same schema runs on TiDB Cloud.
- **Known limitation:** an emergency vehicle that never reports `VEHICLE_CLEARED` holds its green until an operator intervenes. The same applies to a queued vehicle whose clearance is lost. Next step: dwell-time expiry with an alert.

## 5. Implementation status & next steps

**Completed**

- [x] Domain engine: signal state machine, invariants, scheduler, emergency, manual override, desired vs actual, fault modes
- [x] Per-junction actor with serialized mailbox, deadline timers, in-memory store
- [x] MySQL persistence: migrations, transactional commit with optimistic versioning, global event dedupe, filterable audit history
- [x] Simulated PLC: auto-ACK with latency, injected NACK, delayed ACK, OFFLINE and back, divergent reports, manual-ACK mode
- [x] Crash recovery: `RESTORE` on boot, resend of in-flight commands, absolute deadlines, post-restart status check
- [x] REST API with strict request validation, consistent outcome/error format and status codes
- [x] Live updates over Server-Sent Events (snapshot on connect, then per commit, with a 15 s ping)
- [x] API docs: OpenAPI 3.1 at `/api/openapi.json`, Swagger UI at `/api/docs`, `api.http`
- [x] Operator console: desired vs actual signals per approach, queues, mode and controller status; traffic, operator and PLC panels; the one-click concurrent stress test; filtered audit log; switching between and creating junctions; busy and disabled states; offline and rejection banners; automatic reconnect
- [x] Backend tests: 206, covering unit, concurrency, recovery and HTTP (every endpoint, malformed payloads, SSE, the five-input concurrent stress case over HTTP, store outage or dropped connection → 503), plus a seeded randomized safety test with random restarts (40 seeds by default; 1,000 × 600 steps passes)
- [x] MySQL integration tests: 10 more, run against TiDB Cloud (AWS Oregon) when `TEST_DATABASE_URL` is set in the shell or `backend/.env`. They cover the store contract, migrations, the database refusing a negative queue count, and a hard kill with a command in flight followed by a restart on a fresh connection pool. All 10 pass.
- [x] Console tests: 40, covering the reducer's merge rules (stale snapshots, reconnects, polls versus the stream, junctions that disappear), the stress-test plan, the junction form validation and the id helpers
- [x] Deployed and live (links at the top): the console on Netlify, the API on Render, MySQL on TiDB Cloud (AWS Oregon, the same region as the API), CORS limited to the console's origin, and an UptimeRobot monitor keeping the API awake. Checked after the deploy: `/api/health` reports the MySQL store, the SSE stream and its pings pass through Render's proxy, other origins are refused, bad requests get 400/404, and the console goes live with no browser errors on desktop and mobile.

**Not automated**

Every item in the brief is done. One part is checked by hand instead of by automated tests:

- [ ] Console UI tests: the logic has unit tests, but the components were checked by hand in a browser (desktop, and 390 px wide for mobile), including the backend going down and coming back. There are no automated UI tests.

**What I'd build next**

- A dwell-time limit for vehicles that never send `VEHICLE_CLEARED`, emergencies above all, with an operator alert (see the known limitation in section 4)
- Authentication and roles. Today any client can send operator commands and controller injections, and `operator_id` is taken on trust.
- A real controller adapter (Modbus or OPC UA) in its own process, replacing the in-process simulator
- MQTT ingestion next to REST, the bonus item in the brief
- Per-junction leases so that more than one API instance can run
- Retention for `audit_log` and `processed_events`, which currently grow without limit
- Page the audit log by `(at, id)` instead of `id` alone. TiDB hands out `AUTO_INCREMENT` values in blocks (the live log jumped from id 3 to 4001 after a restart), so on TiDB a newer row isn't guaranteed a higher id, and on a long log "older entries" could skip rows. The log itself is ordered by time, so what the console shows is correct.

## 6. AI / tool usage

**How I worked**

1. **Research first.** Before writing any code I talked the brief through with **Gemini** and searched Google a lot, to understand the problem and compare the options.
2. **Stack and architecture.** From that I chose the stack and the architecture to follow: a REST API on MySQL, an operator console in the browser, the four layers the brief asks for kept separate (transport, domain engine, persistence, controller adapter), and free hosting on Netlify, Render and TiDB Cloud.
3. **Four steps.** I split the build into four steps and started each one only after the previous one was finished and checked:
   1. the domain engine (state machine, scheduler, safety rules)
   2. persistence, the controller simulator and crash recovery
   3. the REST API, the live stream and the API docs
   4. the operator console and this README
4. **Tested before pushing.** Before the work went to GitHub I tested it myself: the backend and the console running locally, both test suites, and the MySQL integration tests against TiDB Cloud, checking each step against the brief.
5. **Deployment.** I set up TiDB Cloud, Render and Netlify, and the UptimeRobot monitor that keeps the API awake.

**AI tools and what they were used for**

| Tool | Used for |
|---|---|
| Gemini | Talking through the brief and the options before I started |
| Claude Code (Anthropic's AI coding agent, model Claude Opus 5.5) | Worked in this repository under my direction, one step at a time. Proposed the detailed design within that architecture (a pure `decide()` core, per-junction actors, optimistic versioning, absolute deadlines) and the policies in sections 2–4. Wrote the backend, the console, the tests, the OpenAPI document, `api.http` and this README. Ran the tests and type checks, and drove the console in a headless browser to check the stress test, the offline banners and the mobile layout. Looked up current facts on the web, such as which free MySQL hosts still exist. Made the commits under my name. |

I set the constraints throughout: nothing hardcoded to Junction A, a plain control-panel look for the console, and small single-purpose commits.

**How the output was checked.** The safety rules are enforced by tests, not only by reading the code. In the seeded randomized test, any illegal command throws and fails the run, and every confirmed transition is checked for legality and for full yellow and all-red times, including across random restarts. Every endpoint has HTTP tests, and the concurrent stress case runs both as a test and from the console.

**Other tools:** Google search, TypeScript, Vitest, supertest, zod, Swagger UI, Docker Compose for a local MySQL, and UptimeRobot.

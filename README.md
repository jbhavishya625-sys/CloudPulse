# CloudPulse

CloudPulse is a MERN dashboard for monitoring public HTTPS endpoints. It was built for the Frigga Cloud Labs Software Developer Internship assessment.

## Live deployment

| Resource | URL |
| --- | --- |
| Frontend on Vercel | [cloud-pulse-six.vercel.app](https://cloud-pulse-six.vercel.app) |
| Backend on Render | [cloudpulse-92el.onrender.com](https://cloudpulse-92el.onrender.com) |
| Backend health API | [GET /api/health](https://cloudpulse-92el.onrender.com/api/health) |
| GitHub repository | [jbhavishya625-sys/CloudPulse](https://github.com/jbhavishya625-sys/CloudPulse) |

## Features

- Register, sign in, and manage up to 10 monitors per account.
- View service status, recent check history, uptime, and average latency.
- Follow outages in the incident timeline, acknowledge open incidents, and see when services recover.
- Search by service name, refresh manually, or let the dashboard refresh every 15 seconds.

## Application screenshots

The [live sign-in screen](docs/screenshots/live-sign-in.jpg) and dashboard were captured during verification. The dashboard shows one healthy public endpoint and an open incident for a deliberately unreachable test monitor.

![Live CloudPulse dashboard showing service health, check history, and an open test incident](docs/screenshots/live-dashboard.jpg)

## Stack and architecture

React 18 and Vite 6 serve the dashboard. Node.js 22 and Express 4 provide the REST API. MongoDB and Mongoose 9 store users, services, checks, and incidents. Authentication uses bcrypt and signed JWTs.

```mermaid
flowchart LR
    Browser["React dashboard"] -->|"REST API · Bearer JWT"| API["Express API"]
    API --> DB[("MongoDB")]
    Monitor["Monitor · same Node.js process"] -->|"HTTPS HEAD"| Endpoint["Public endpoint"]
    Monitor -->|"Write checks and incidents"| DB
```

The API scopes service and incident operations to the authenticated user. The monitor runs once at startup and schedules a tick every 60 seconds. It skips a tick if a cycle is still running. Each cycle writes check results and updates incident and service state. Checks have a seven-day retention period. The API uses up to the latest 100 checks per service for metrics, and the dashboard shows up to 40 check bars.

The monitor accepts credential-free HTTPS URLs on port 443, blocks non-public addresses, validates DNS results, and uses a validated address for the connection. The API also uses Helmet, a 16 KB JSON body limit, and CORS for the configured frontend origin.

## Project structure

```text
client/
  src/main.jsx         React screens, dashboard state, and API requests
  src/style.css        Dashboard styles
  index.html          Vite entry page
  vite.config.js      Local dev and build settings
  vercel.json         Frontend deployment settings
server/
  index.js            Startup, monitoring schedule, and shutdown
  app.js              REST routes and monitoring cycle
  auth.js             Bearer token verification
  models.js           Mongoose schemas and indexes
  monitor.js          URL validation and HTTPS probe
  app.test.js         34 API and monitoring tests
  monitor.test.js     23 URL validation and probe tests
  render.yaml         Backend deployment blueprint
docs/
  interview-notes.md  Architecture, testing, and design notes
  screenshots/        Live application and CodeZero review screenshots
```

## Local setup

Use Git, Node.js 22, npm, and a local MongoDB instance or MongoDB Atlas. The setup commands use PowerShell on Windows.

```powershell
git clone https://github.com/jbhavishya625-sys/CloudPulse.git
Set-Location CloudPulse
```

Set the backend values in the server process environment or `server/.env`. For the frontend, set `VITE_API_URL` in the Vite process environment or `client/.env` when the default URL is unsuitable.

| Setting | Where | Value |
| --- | --- | --- |
| `MONGO_URI` | Server | MongoDB connection string for the CloudPulse database |
| `JWT_SECRET` | Server | Random secret with at least 32 characters |
| `CLIENT_ORIGIN` | Server | Exact browser frontend origin for CORS, with no path or trailing slash. Use `http://localhost:5173` for local Vite development. |
| `PORT` | Server | Optional. Defaults to `4000` locally |
| `VITE_API_URL` | Client | Backend origin, without a path or trailing slash. Defaults to `http://localhost:4000`. The client appends `/api`. |

Generate a local secret with `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"`. For Atlas, give the database user read/write access to the CloudPulse database and allow connections from the backend host.

Start the API in one terminal and the client in another. Use `npm.cmd ci` for a fresh checkout with lockfiles.

```powershell
Set-Location server
npm.cmd ci
npm.cmd start
```

```powershell
Set-Location client
npm.cmd ci
npm.cmd run dev
```

Open [the local dashboard](http://localhost:5173). Check the API with `curl.exe -fsS http://localhost:4000/api/health`. The response contains `ok: true` and a timestamp.

## REST API

Protected routes require the `Authorization: Bearer <token>` header.

| Method | Path | Access | Request and result |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | `200` with `{ ok, timestamp }` |
| POST | `/api/auth/register` | Public | Send `{ email, password }`. `201` with `{ token }` |
| POST | `/api/auth/login` | Public | Send `{ email, password }`. `200` with `{ token }` |
| GET | `/api/services` | Protected | `200` with the account's services, latest checks, uptime percentage, and average latency in milliseconds |
| POST | `/api/services` | Protected | Send `{ name, url }`. `201` with the new service in the `pending` state |
| DELETE | `/api/services/:id` | Protected | `204` after deleting the service and its checks and incidents |
| GET | `/api/incidents` | Protected | `200` with up to 100 of the account's incidents, newest first |
| PATCH | `/api/incidents/:id` | Protected | Acknowledges an open incident without a request body. `200` with the updated incident |

Passwords must be 8–72 characters. Service names must be 1–80 characters after trimming. The API uses `{ "error": "message" }` for application errors. Invalid input returns `400`, invalid credentials or tokens return `401`, missing or inaccessible resources return `404`, and duplicate accounts or exceeded monitor limits return `409`. The authentication rate limiter returns `429` when its request allowance is used up.

## Automated verification

Run from the project directory after dependencies are available.

```powershell
Push-Location server
npm.cmd run check
npm.cmd test
npm.cmd audit
Pop-Location

Push-Location client
npm.cmd run build
npm.cmd audit
Pop-Location
```

The backend suite has **57 tests**. It uses Node's test runner, Supertest, and a temporary local MongoDB process started by `mongodb-memory-server`. The process needs a MongoDB test binary and loopback access. The tests do not need an Atlas account.

| Check | Verified result |
| --- | --- |
| Backend syntax check | Passed |
| Backend automated tests | **57 passed, 0 failed, 0 skipped** |
| Frontend production build | Successful |
| Backend and frontend `npm audit` | **0 vulnerabilities reported** in each package |

The incident lifecycle tests run the monitoring cycle with deterministic probe results.

### Five added security and reliability cases

| Case | Expected result |
| --- | --- |
| Sign-up and login share the auth limiter | With the test limit set to one request, sign-up returns `201` and the following login returns `429`. |
| JWT signed with a different secret | The protected endpoint returns `401`. |
| JWT signed using HS512 | The protected endpoint returns `401` because verification allows HS256 only. |
| JWT missing `sub` | The protected endpoint returns `401`. |
| Unexpected probe exception for one service | The cycle records no check for that service and still records the other service's check. |

The shared integration app uses a test-only `createApp` option to allow 1,000 requests per 60 seconds so the auth counter does not interfere with unrelated tests. The rate-limit test creates a separate app with its own counter and a one-request limit. Production startup allows **10 requests per 60 seconds per IP** as seen by Express, shared across registration and login.

## Deployment

1. Import the repository into Vercel and use `client` as the Root Directory. Note the frontend's production origin. The Vite project builds with `npm run build` and serves `dist`. [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json)
2. In Render, create a Blueprint and enter `server/render.yaml` in the Blueprint Path field. The service root is `server` and the start command is `node index.js`. The build command `npm ci --omit=dev` installs locked runtime dependencies and skips the backend test dependencies. The locked backend dependencies accept Node.js 22. [Render Blueprint setup](https://render.com/docs/infrastructure-as-code)
3. Provide `MONGO_URI`, `JWT_SECRET`, and `CLIENT_ORIGIN` in Render. Set `CLIENT_ORIGIN` to the exact Vercel origin for CORS, including `https://` and with no trailing slash. Ensure Atlas allows the backend's connections. Render supplies `PORT` and uses `/api/health` to check the service. [Render health checks](https://render.com/docs/health-checks)
4. Set `VITE_API_URL` in Vercel to the Render backend origin, with no trailing slash or `/api` suffix. The client appends `/api` automatically. Deploy or redeploy the frontend to pick up this build-time value, then check the live API health endpoint and complete the manual checklist. [Vite environment variables](https://vite.dev/guide/env-and-mode)

### Render Free tier

The backend runs the API and scheduler in a single process. Render spins down its Free web service after 15 minutes without inbound traffic. While the backend sleeps, monitoring checks and incident updates pause. The first request after an idle period can take about a minute while the service starts. Monitoring resumes after startup. [Render idle spin-down and startup](https://render.com/docs/free#spinning-down-on-idle)

## Manual functionality checklist

These checks were recorded on 12 December 2026 using disposable accounts. A dash means there is no recorded manual result for that environment.

| Check | Local | Live |
| --- | --- | --- |
| Health endpoint returned HTTP 200 and `ok: true` | Passed | Passed |
| Register, sign out, and sign back in | Passed | Passed |
| Reject an incorrect password | Passed | — |
| Add a public HTTPS monitor and show its pending state | Passed | Passed |
| Reject an HTTP monitor URL | Passed | — |
| Show monitor status, uptime, latency, and check history | Passed | Passed |
| Show an open incident for a failing monitor | Passed | Passed |
| Acknowledge an open incident | Passed | — |
| Filter monitors by name | Passed | Passed |
| Delete a test monitor and its related incident | Passed | Passed |
| Keep saved monitors after signing out and signing back in | Passed | Passed |
| Use the dashboard at a 375 px viewport | Passed | — |

On the live app, a reload also confirmed the deleted monitor stayed removed while the other monitor remained. The automated suite covers incident recovery.

## AI-assisted development

| Contributor | Actual contribution |
| --- | --- |
| Frigga CodeZero | Technical reviews and recommendations, including stronger rate-limit and JWT test coverage and per-service monitoring error isolation. |
| Kiro | Implementation assistance, debugging, regression fixes, code refinement, and documentation. Helped implement the additional tests and monitoring change based on CodeZero's recommendations. |
| Developer | Manually ran and verified the baseline tests, build, and audits, and troubleshot the project. |
| Codex | Final readability and regression-test refinements, deployment configuration updates, browser verification, and submission documentation. |

### Post-development CodeZero technical reviews

These five screenshots record CodeZero's analysis and recommendations after development. Test, build, audit, and browser results are recorded in the verification sections above.

| Review | Scope | Screenshot |
| --- | --- | --- |
| Architecture | React and Express request flow, MongoDB collections, and the in-process monitor | [Project review](docs/screenshots/01-codezero-project-review.png) |
| Security | JWT handling, bcrypt, SSRF safeguards, input validation, and rate limiting | [Security review](docs/screenshots/02-codezero-security-review.png) |
| Automated testing | Authentication, incident lifecycle, probe error isolation, and coverage gaps | [Testing review](docs/screenshots/03-codezero-testing.png) |
| Monitoring | Scheduler behavior, per-service failures, metrics, incident deduplication, and recovery | [Monitoring review](docs/screenshots/04-codezero-monitoring.png) |
| Deployment | Environment-variable handling, the Vercel CORS origin, MongoDB Atlas, and Render Free tier limits | [Deployment review](docs/screenshots/05-codezero-deployment.png) |

See [interview notes](docs/interview-notes.md) for the request flow, data model, security controls, test strategy, and design trade-offs.

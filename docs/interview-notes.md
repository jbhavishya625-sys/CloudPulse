# CloudPulse interview notes

## Architecture and request flow

- The React client in `client/src/main.jsx` renders the auth screen and dashboard. After sign-in it fetches services and incidents together on mount, on manual refresh, and every 15 seconds. CORS allows requests from the configured frontend origin.
- `server/index.js` connects to MongoDB before starting Express. It starts the first monitoring cycle immediately and schedules the next tick every 60 seconds.
- `server/app.js` defines the REST routes and the monitoring cycle. `auth.js` verifies Bearer tokens, `models.js` defines the data model, and `monitor.js` makes the HTTPS checks.
- CloudPulse is deployed as a static Vite frontend on Vercel and a single Node.js API process on Render, with MongoDB Atlas for persistent data. The browser calls the API. Only the backend talks to MongoDB and probes services. [Live links and verification](../README.md#live-deployment)

## Authentication and JWT

1. Registration validates the email and password, normalizes the email, and stores a bcrypt hash with 12 rounds. Login looks up the normalized email and compares the submitted password with the hash.
2. A successful request returns an HS256 JWT signed with the server secret. Its subject, `sub`, is the user ID and its expiration is one day.
3. React stores the token in `sessionStorage` and sends it as `Authorization: Bearer <token>`. Middleware verifies the signature and expiry, allows HS256 only, and requires a string subject.
4. Middleware sets `req.owner`. Service and incident routes use it to scope reads and writes. Returning `404` for a missing or inaccessible record avoids disclosing which IDs belong to other accounts.
5. A protected `401` returns the browser to sign-in. Sign-out removes the stored token. An issued token can remain valid until it expires.

## MongoDB models

| Model | Main fields | Relationships and indexes |
| --- | --- | --- |
| `User` | Unique email, password hash | One user owns many services and incidents. Queries omit the password unless explicitly selected. |
| `Service` | Owner, name, URL, state, last check time | The owner is a user ID. Each service can have many checks and incidents. State starts at `pending`. |
| `Check` | Service ID, `up`, latency in milliseconds, HTTP status | Service ID and creation time are indexed for history. A separate TTL index expires checks after seven days. Status `0` means the probe received no HTTP status. |
| `Incident` | Owner, service ID, service name, state, resolution time | Indexed by owner and creation time for listing, and by service and state for recovery updates. |

Mongoose records creation and update timestamps for all four models. These relationships use ObjectId references. The delete route removes the service and explicitly deletes its related checks and incidents.

## Monitoring and incident lifecycle

1. The scheduler skips a tick if the previous cycle is still running. A cycle reads services through a cursor and probes them one at a time.
2. The probe sends an HTTPS `HEAD` request with a five-second socket timeout. HTTP 200–399 counts as up. Validation, DNS, connection, or timeout failures produce a down result with status `0`.
3. The cycle saves the result as a check. A transition from pending or up to down creates an `open` incident. Consecutive down results leave the existing incident in place.
4. The owner can acknowledge an open incident. This records the response to the outage while the service can still be down.
5. A transition from down to up resolves open and acknowledged incidents for that service and sets their resolution time. The cycle also updates the service state and last check time.
6. A per-service `try/catch` logs an unexpected processing error and lets the cursor continue. The scheduler separately logs cycle-level failures and clears its running flag for the next tick.

## SSRF and authentication rate limiting

**SSRF** means using the backend to send requests to destinations the caller could not otherwise reach. CloudPulse validates the URL before saving it. It accepts HTTPS on port 443, rejects embedded credentials and IPv6 literals, and rejects IPv4 literals outside the public unicast range.

At check time, the monitor resolves the hostname and requires every DNS answer to be public unicast. Private, loopback, and link-local addresses are rejected. The HTTPS connection uses a selected validated DNS address through the lookup callback. This prevents a second lookup from supplying a different address for a new connection. The HTTP client does not follow redirects.

**Auth throttling** uses one in-memory counter per IP for registration and login together. The production default is 10 requests per 60 seconds and excess requests return `429`. The shared integration app uses 1,000 requests per window. A separate test app uses a limit of one to verify that a successful registration consumes the allowance for the following login.

## Testing and verified fixes

The Node runner executes 57 cases. Supertest sends requests to the Express app. The integration tests use a temporary MongoDB process and clear collections between cases. The monitor tests call the validator and probe directly. They cover rejected addresses and a reserved DNS name without relying on a third-party endpoint being up.

| Challenge | Implemented solution and verification |
| --- | --- |
| Auth traffic across cases could exhaust the shared limiter. | Inject a higher limit into the integration app and verify blocking with a separate low-limit app. The dedicated case checks `201` followed by `429`. |
| JWT failure paths needed explicit coverage. | The app verifies the signature and HS256 and requires a subject. The three added cases verify `401` for a wrong secret, an HS512 token, and a missing subject. |
| An unexpected error could stop work on the other services. | Catch and log errors within each service iteration. The injected probe test checks that the failing service has no check and the next service has the expected result. |
| One history query per service would add database round trips. | The route fetches checks for all the account's service IDs in a single query and groups them in memory. The implementation uses two queries for the service list and its history. |
| The acknowledgement response needs the updated state. | The Mongoose update uses `returnDocument: 'after'`. The API test verifies that the response contains `acknowledged`. |

The creation, recovery, duplicate-prevention, and error-isolation tests call the monitoring cycle with controlled probe results. The live browser checks verified sign-in, sign-out, search, deletion, and data persistence. The live dashboard also recorded a healthy HTTPS check and an open incident for an intentionally unreachable test monitor. [Manual results](../README.md#manual-functionality-checklist)

## Design decisions and trade-offs

- The in-process scheduler makes setup and deployment simpler. Serial probes can make a cycle longer than its interval, and multiple API instances would each run their own cycle.
- Render Free pauses the API process after 15 minutes without inbound traffic, so checks and incident updates pause too. The first request after a spin-down can take about a minute to wake the backend. [Render idle spin-down and startup](https://render.com/docs/free#spinning-down-on-idle)
- A single failed check opens an incident quickly. A temporary failure can therefore create an incident that resolves on the next successful check. The interface reports incidents in the dashboard.
- A `HEAD` request limits response data. Some endpoints handle `HEAD` and `GET` differently, so the monitor measures the behavior of `HEAD`.
- The service list batches history reads and caps the response to 100 checks per service. The database query can still return older records for grouping, and the uptime figure describes the returned check window.
- The tab-scoped token is easy to use with a separate API origin. Because JavaScript can read `sessionStorage`, token protection also depends on preventing script injection. The rate-limit counter lives in the API process, so it resets when the process restarts.

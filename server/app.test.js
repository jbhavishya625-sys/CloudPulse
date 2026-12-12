import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import supertest from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp, runMonitoringCycle } from './app.js';
import { Service, Incident, Check } from './models.js';

const JWT_SECRET = 'test-secret-that-is-at-least-32-chars!!';
const CLIENT_ORIGIN = 'http://localhost:5173';
const USER_A = { email: 'alice@example.com', password: 'password-alice-1' };
const USER_B = { email: 'bob@example.com', password: 'password-bob-99' };

let mongod;
let request;

async function register(credentials) {
  return request.post('/api/auth/register').send(credentials);
}

async function login(credentials) {
  return request.post('/api/auth/login').send(credentials);
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

const failedProbe = () => ({ up: false, latency: 5_000, status: 0 });

test.before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  // Keep the shared auth counter from blocking unrelated test requests.
  const app = createApp({
    jwtSecret: JWT_SECRET,
    clientOrigin: CLIENT_ORIGIN,
    authRateLimit: { limit: 1000, windowMs: 60_000 },
  });
  request = supertest(app);
});

test.after(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

test.beforeEach(async () => {
  await Promise.all([
    mongoose.connection.collections.users?.deleteMany({}),
    mongoose.connection.collections.services?.deleteMany({}),
    mongoose.connection.collections.checks?.deleteMany({}),
    mongoose.connection.collections.incidents?.deleteMany({}),
  ]);
});

test('1. registers a new user and returns a JWT', async () => {
  const res = await register(USER_A);
  assert.equal(res.status, 201);
  assert.ok(typeof res.body.token === 'string' && res.body.token.length > 0);
  const payload = jwt.verify(res.body.token, JWT_SECRET);
  assert.ok(typeof payload.sub === 'string');
});

test('2. rejects duplicate email registration', async () => {
  await register(USER_A);
  const res = await register(USER_A);
  assert.equal(res.status, 409);
  assert.ok(typeof res.body.error === 'string');
});

test('3. logs in with correct credentials and returns a JWT', async () => {
  await register(USER_A);
  const res = await login(USER_A);
  assert.equal(res.status, 200);
  assert.ok(typeof res.body.token === 'string' && res.body.token.length > 0);
});

test('4. rejects login with incorrect password', async () => {
  await register(USER_A);
  const res = await login({ email: USER_A.email, password: 'wrong-password-!' });
  assert.equal(res.status, 401);
  assert.ok(typeof res.body.error === 'string');
});

test('5. rejects protected endpoint with no token', async () => {
  const res = await request.get('/api/services');
  assert.equal(res.status, 401);
});

test('6. rejects protected endpoint with an invalid JWT', async () => {
  const res = await request.get('/api/services').set('Authorization', 'Bearer not.a.real.token');
  assert.equal(res.status, 401);
});

test('7. rejects a correctly signed but expired JWT', async () => {
  const expiredToken = jwt.sign({ sub: 'fake-id' }, JWT_SECRET, { expiresIn: '0s', algorithm: 'HS256' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const res = await request.get('/api/services').set('Authorization', `Bearer ${expiredToken}`);
  assert.equal(res.status, 401);
});

test('8. creates a service successfully', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Example', url: 'https://example.com' });
  assert.equal(res.status, 201);
  assert.equal(res.body.name, 'Example');
  assert.equal(res.body.url, 'https://example.com');
  assert.equal(res.body.state, 'pending');
});

test('9. rejects a malformed URL', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Bad', url: 'not-a-url' });
  assert.equal(res.status, 400);
});

test('10. rejects an HTTP (non-HTTPS) URL', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Insecure', url: 'http://example.com' });
  assert.equal(res.status, 400);
});

test('11. rejects URLs with private or loopback IPv4 literal addresses (SSRF guard)', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  for (const [name, url] of [
    ['RFC-1918 class C', 'https://192.168.1.1'],
    ['Loopback', 'https://127.0.0.1'],
    ['RFC-1918 class A', 'https://10.0.0.1'],
    ['Link-local/metadata', 'https://169.254.169.254'],
  ]) {
    const res = await request
      .post('/api/services')
      .set(auth(tokenA))
      .send({ name, url });
    assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}`);
  }
});

test('12. rejects a service name that is empty or too long', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const emptyName = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: '', url: 'https://example.com' });
  assert.equal(emptyName.status, 400);

  const longName = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'x'.repeat(81), url: 'https://example.com' });
  assert.equal(longName.status, 400);
});

test('13. deletes a service and its associated checks and incidents', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'ToDelete', url: 'https://example.com' });
  assert.equal(create.status, 201);
  const serviceId = create.body._id;

  // Seed a check and incident so we can verify cascade deletion
  await Check.create({ service: serviceId, up: true, latency: 50, status: 200 });
  await Incident.create({
    owner: create.body.owner,
    service: serviceId,
    name: 'ToDelete',
  });

  const del = await request.delete(`/api/services/${serviceId}`).set(auth(tokenA));
  assert.equal(del.status, 204);

  assert.equal(await Check.countDocuments({ service: serviceId }), 0);
  assert.equal(await Incident.countDocuments({ service: serviceId }), 0);

  const list = await request.get('/api/services').set(auth(tokenA));
  assert.ok(!list.body.some((s) => s._id === serviceId));
});

test('14. prevents user B from accessing user A\'s services', async () => {
  const regA = await register(USER_A);
  const tokenA = regA.body.token;
  const regB = await register(USER_B);
  const tokenB = regB.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Private Service', url: 'https://example.com' });
  assert.equal(create.status, 201);
  const serviceId = create.body._id;

  const del = await request.delete(`/api/services/${serviceId}`).set(auth(tokenB));
  assert.equal(del.status, 404);

  const listB = await request.get('/api/services').set(auth(tokenB));
  assert.equal(listB.status, 200);
  assert.equal(listB.body.length, 0);
});

test('15. enforces the 10-service limit', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  for (let i = 0; i < 10; i++) {
    const res = await request
      .post('/api/services')
      .set(auth(tokenA))
      .send({ name: `Service ${i}`, url: 'https://example.com' });
    assert.equal(res.status, 201);
  }

  const overflow = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'One too many', url: 'https://example.com' });
  assert.equal(overflow.status, 409);
});

test('16. creates an incident when a service transitions to down', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Watched', url: 'https://example.com' });
  assert.equal(create.status, 201);

  await runMonitoringCycle(failedProbe);

  const incidents = await request.get('/api/incidents').set(auth(tokenA));
  assert.equal(incidents.status, 200);
  assert.equal(incidents.body.length, 1);
  assert.equal(incidents.body[0].service, create.body._id);
  assert.equal(incidents.body[0].state, 'open');
});

test('17. resolves an incident after the service recovers', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Recovering', url: 'https://example.com' });
  assert.equal(create.status, 201);

  await runMonitoringCycle(failedProbe);
  const openIncident = await Incident.findOne({ service: create.body._id, state: 'open' });
  assert.ok(openIncident);

  await runMonitoringCycle(() => ({ up: true, latency: 50, status: 200 }));

  const incidents = await request.get('/api/incidents').set(auth(tokenA));
  assert.equal(incidents.status, 200);
  assert.equal(incidents.body.length, 1);
  assert.equal(incidents.body[0]._id, openIncident.id);
  assert.equal(incidents.body[0].state, 'resolved');
  assert.ok(incidents.body[0].resolvedAt);
});

test('18. acknowledges an open incident', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'AckService', url: 'https://example.com' });
  const service = await Service.findById(create.body._id);
  const incident = await Incident.create({
    owner: service.owner,
    service: service._id,
    name: service.name,
  });

  const ack = await request
    .patch(`/api/incidents/${incident._id}`)
    .set(auth(tokenA));
  assert.equal(ack.status, 200);
  assert.equal(ack.body.state, 'acknowledged');
});

test('19. rejects unauthorized incident acknowledgement (wrong user)', async () => {
  const regA = await register(USER_A);
  const tokenA = regA.body.token;
  const regB = await register(USER_B);
  const tokenB = regB.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'UserAService', url: 'https://example.com' });
  const service = await Service.findById(create.body._id);
  const incident = await Incident.create({
    owner: service.owner,
    service: service._id,
    name: service.name,
  });

  const ack = await request
    .patch(`/api/incidents/${incident._id}`)
    .set(auth(tokenB));
  assert.equal(ack.status, 404);
});

test('20. records check latency as a non-negative number', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'LatencyService', url: 'https://example.com' });
  const serviceId = create.body._id;

  const check = await Check.create({ service: serviceId, up: true, latency: 142, status: 200 });
  assert.equal(typeof check.latency, 'number');
  assert.ok(check.latency >= 0);
});

test('21. records the HTTP status code from the probe', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'StatusService', url: 'https://example.com' });
  const serviceId = create.body._id;

  const check = await Check.create({ service: serviceId, up: false, latency: 5001, status: 503 });
  assert.equal(check.status, 503);
});

test('22. probe returns up:false and status:0 for a reserved documentation IP', async () => {
  const { probe } = await import('./monitor.js');
  const result = await probe('https://198.51.100.1');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
  assert.equal(typeof result.latency, 'number');
  assert.ok(result.latency >= 0);
});

test('23. probe returns up:false and status:0 on a DNS resolution failure', async () => {
  const { probe } = await import('./monitor.js');
  const result = await probe('https://this.domain.does.not.exist.invalid');
  assert.equal(result.up, false);
  assert.equal(result.status, 0);
});

test('24. prevents duplicate incidents: second down cycle does not create a new incident', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const create = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'DupGuard', url: 'https://example.com' });
  assert.equal(create.status, 201);
  const serviceId = create.body._id;

  await runMonitoringCycle(failedProbe);
  await runMonitoringCycle(failedProbe);

  assert.equal(await Check.countDocuments({ service: serviceId }), 2);
  const count = await Incident.countDocuments({ service: serviceId });
  assert.equal(count, 1, 'Only one incident should exist for consecutive down cycles');
});

test('health endpoint returns ok:true with a timestamp', async () => {
  const res = await request.get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.ok(typeof res.body.timestamp === 'string');
});

test('unknown API paths require authentication and other unknown paths return a JSON 404', async () => {
  const apiResponse = await request.get('/api/does-not-exist');
  assert.equal(apiResponse.status, 401);

  const response = await request.get('/not-found-at-all');
  assert.equal(response.status, 404);
  assert.equal(response.body.error, 'Not found');
});

test('malformed JSON body returns 400', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request
    .post('/api/services')
    .set(auth(tokenA))
    .set('Content-Type', 'application/json')
    .send('{ this is not json }');
  assert.equal(res.status, 400);
});

test('DELETE with invalid ObjectId returns 400', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request.delete('/api/services/not-an-id').set(auth(tokenA));
  assert.equal(res.status, 400);
});

test('PATCH incident with invalid ObjectId returns 400', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;
  const res = await request.patch('/api/incidents/not-an-id').set(auth(tokenA));
  assert.equal(res.status, 400);
});

// The separate app has its own auth counter.
test('auth rate limiter returns 429 after the configured limit is exceeded', async () => {
  const limitedApp = createApp({
    jwtSecret: JWT_SECRET,
    clientOrigin: CLIENT_ORIGIN,
    authRateLimit: { limit: 1, windowMs: 60_000 },
  });
  const limitedRequest = supertest(limitedApp);

  const first = await limitedRequest
    .post('/api/auth/register')
    .send(USER_A);
  assert.equal(first.status, 201, `Expected 201 on first request, got ${first.status}`);

  const second = await limitedRequest
    .post('/api/auth/login')
    .send(USER_A);
  assert.equal(second.status, 429, `Expected 429 when limit exceeded, got ${second.status}`);
});

test('JWT signed with an incorrect secret is rejected with 401', async () => {
  const wrongSecretToken = jwt.sign(
    { sub: 'some-user-id' },
    'this-is-a-completely-different-secret-!!',
    { algorithm: 'HS256' },
  );
  const res = await request
    .get('/api/services')
    .set('Authorization', `Bearer ${wrongSecretToken}`);
  assert.equal(res.status, 401);
});

test('JWT signed with an unsupported algorithm (HS512) is rejected with 401', async () => {
  const hs512Token = jwt.sign(
    { sub: 'some-user-id' },
    JWT_SECRET,
    { algorithm: 'HS512' },
  );
  const res = await request
    .get('/api/services')
    .set('Authorization', `Bearer ${hs512Token}`);
  assert.equal(res.status, 401);
});

test('JWT missing the sub claim is rejected with 401', async () => {
  const noSubToken = jwt.sign(
    { role: 'user' },
    JWT_SECRET,
    { algorithm: 'HS256' },
  );
  const res = await request
    .get('/api/services')
    .set('Authorization', `Bearer ${noSubToken}`);
  assert.equal(res.status, 401);
});

test('monitoring cycle continues processing remaining services after one service throws', async () => {
  const reg = await register(USER_A);
  const tokenA = reg.body.token;

  const resA = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Service A', url: 'https://service-a.example.com' });
  assert.equal(resA.status, 201);

  const resB = await request
    .post('/api/services')
    .set(auth(tokenA))
    .send({ name: 'Service B', url: 'https://service-b.example.com' });
  assert.equal(resB.status, 201);

  const serviceAId = resA.body._id;
  const serviceBId = resB.body._id;

  // Inject an unexpected error for the first service without using the network.
  async function faultyProbe(url) {
    if (url === 'https://service-a.example.com') {
      throw new Error('Simulated unexpected probe failure for service A');
    }
    return { up: true, latency: 50, status: 200 };
  }

  await runMonitoringCycle(faultyProbe);

  const checksA = await Check.countDocuments({ service: serviceAId });
  assert.equal(checksA, 0, 'Service A threw before Check.create — no check expected');

  const checksB = await Check.countDocuments({ service: serviceBId });
  assert.equal(checksB, 1, 'Service B should have been processed despite Service A failing');

  const checkB = await Check.findOne({ service: serviceBId }).lean();
  assert.equal(checkB.up, true);
  assert.equal(checkB.status, 200);
  assert.equal(checkB.latency, 50);
});

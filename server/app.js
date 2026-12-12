import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { probe, validateUrl } from './monitor.js';
import { User, Service, Check, Incident } from './models.js';
import { createAuthMiddleware } from './auth.js';

const asyncRoute = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);
const sendError = (res, status, error) => res.status(status).json({ error });
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

export function createApp({ jwtSecret, clientOrigin, authRateLimit = {} }) {
  if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
  if (!clientOrigin) throw new Error('CLIENT_ORIGIN is required');

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({
    origin: clientOrigin,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }));
  app.use(express.json({ limit: '16kb' }));

  // Tests can override the shared auth limit. Startup uses 10 requests per minute per IP.
  const authLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    ...authRateLimit,
  });

  app.get('/api/health', (_req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }));

  app.post('/api/auth/:action', authLimiter, asyncRoute(async (req, res) => {
    const { email, password } = req.body ?? {};
    if (
      typeof email !== 'string' || !EMAIL_PATTERN.test(email) || email.length > 254 ||
      typeof password !== 'string' || password.length < 8 || password.length > 72
    ) {
      return sendError(res, 400, 'A valid email and password of 8–72 characters are required');
    }

    const normalizedEmail = email.trim().toLowerCase();

    if (req.params.action === 'register') {
      const user = await User.create({
        email: normalizedEmail,
        password: await bcrypt.hash(password, 12),
      });
      return res.status(201).json({
        token: jwt.sign({ sub: user.id }, jwtSecret, { expiresIn: '1d', algorithm: 'HS256' }),
      });
    }

    if (req.params.action === 'login') {
      const user = await User.findOne({ email: normalizedEmail }).select('+password');
      if (!user || !(await bcrypt.compare(password, user.password))) {
        return sendError(res, 401, 'Invalid email or password');
      }
      return res.status(200).json({
        token: jwt.sign({ sub: user.id }, jwtSecret, { expiresIn: '1d', algorithm: 'HS256' }),
      });
    }

    return sendError(res, 404, 'Not found');
  }));

  app.use('/api', createAuthMiddleware(jwtSecret));

  app.get('/api/services', asyncRoute(async (req, res) => {
    const services = await Service.find({ owner: req.owner }).sort({ createdAt: -1 }).lean();

    // Fetch check history in one query and keep the latest 100 checks per service.
    const serviceIds = services.map((service) => service._id);
    const allChecks = await Check.find({ service: { $in: serviceIds } })
      .sort({ createdAt: -1 })
      .lean();

    const checksByService = new Map();
    for (const check of allChecks) {
      const serviceId = check.service.toString();
      if (!checksByService.has(serviceId)) checksByService.set(serviceId, []);
      const serviceChecks = checksByService.get(serviceId);
      if (serviceChecks.length < 100) serviceChecks.push(check);
    }

    const result = services.map((service) => {
      const checks = checksByService.get(service._id.toString()) ?? [];
      const successfulChecks = checks.filter((check) => check.up).length;
      return {
        ...service,
        checks,
        uptime: checks.length ? (100 * successfulChecks) / checks.length : null,
        averageLatency: checks.length
          ? Math.round(checks.reduce((sum, check) => sum + check.latency, 0) / checks.length)
          : null,
      };
    });

    return res.json(result);
  }));

  app.post('/api/services', asyncRoute(async (req, res) => {
    const { name, url } = req.body ?? {};
    const serviceName = typeof name === 'string' ? name.trim() : '';
    if (!serviceName || serviceName.length > 80 || typeof url !== 'string') {
      return sendError(res, 400, 'A service name (1–80 characters) and HTTPS URL are required');
    }
    try {
      validateUrl(url);
    } catch (error) {
      return sendError(res, 400, error.message);
    }
    if (await Service.countDocuments({ owner: req.owner }) >= 10) {
      return sendError(res, 409, 'Maximum of 10 monitored services reached');
    }
    const service = await Service.create({ owner: req.owner, name: serviceName, url: url.trim() });
    return res.status(201).json(service);
  }));

  app.delete('/api/services/:id', asyncRoute(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendError(res, 400, 'Invalid service ID');
    const service = await Service.findOneAndDelete({ _id: req.params.id, owner: req.owner });
    if (!service) return sendError(res, 404, 'Service not found');
    await Promise.all([
      Check.deleteMany({ service: service._id }),
      Incident.deleteMany({ service: service._id, owner: req.owner }),
    ]);
    return res.status(204).end();
  }));

  app.get('/api/incidents', asyncRoute(async (req, res) => {
    const incidents = await Incident.find({ owner: req.owner }).sort({ createdAt: -1 }).limit(100).lean();
    return res.json(incidents);
  }));

  app.patch('/api/incidents/:id', asyncRoute(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendError(res, 400, 'Invalid incident ID');
    const incident = await Incident.findOneAndUpdate(
      { _id: req.params.id, owner: req.owner, state: 'open' },
      { $set: { state: 'acknowledged' } },
      { returnDocument: 'after', runValidators: true },
    );
    if (!incident) return sendError(res, 404, 'Open incident not found');
    return res.json(incident);
  }));

  app.use((_req, res) => sendError(res, 404, 'Not found'));

  // Express identifies error middleware by its four parameters.
  app.use((error, _req, res, _next) => {
    if (error?.code === 11000) return sendError(res, 409, 'An account with this email already exists');
    if (error?.name === 'ValidationError' || error?.name === 'CastError' || error instanceof SyntaxError) {
      return sendError(res, 400, 'Invalid request');
    }
    console.error('API error:', error?.name || 'UnknownError');
    return sendError(res, 500, 'Unexpected server error');
  });

  return app;
}

export async function runMonitoringCycle(probeOverride) {
  const probeService = probeOverride ?? probe;

  const services = Service.find().cursor();
  for await (const service of services) {
    try {
      const result = await probeService(service.url);

      await Check.create({ service: service._id, ...result });

      const nextState = result.up ? 'up' : 'down';

      // Consecutive down checks belong to the same incident.
      if (nextState === 'down' && service.state !== 'down') {
        await Incident.create({ owner: service.owner, service: service._id, name: service.name });
      }

      if (nextState === 'up' && service.state === 'down') {
        await Incident.updateMany(
          { service: service._id, state: { $in: ['open', 'acknowledged'] } },
          { $set: { state: 'resolved', resolvedAt: new Date() } },
        );
      }

      service.state = nextState;
      service.lastCheckedAt = new Date();
      await service.save();
    } catch (error) {
      // Keep processing the remaining services after an unexpected failure.
      console.error(
        'Monitoring: error processing service',
        service._id.toString(),
        '—',
        error?.name || 'UnknownError',
      );
    }
  }

  // Backstop for delayed MongoDB TTL cleanup.
  await Check.deleteMany({ createdAt: { $lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } });
}

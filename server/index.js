import 'dotenv/config';
import mongoose from 'mongoose';
import { createApp, runMonitoringCycle } from './app.js';

const { MONGO_URI, JWT_SECRET, CLIENT_ORIGIN, PORT = 4000 } = process.env;

if (!MONGO_URI) {
  console.error('Fatal: MONGO_URI environment variable is required');
  process.exit(1);
}
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('Fatal: JWT_SECRET must be set to a random string of at least 32 characters');
  process.exit(1);
}
if (!CLIENT_ORIGIN) {
  console.error('Fatal: CLIENT_ORIGIN environment variable is required');
  process.exit(1);
}

const app = createApp({ jwtSecret: JWT_SECRET, clientOrigin: CLIENT_ORIGIN });

// Skip ticks while a monitoring cycle is already running.
let cycleRunning = false;

async function runScheduledCycle() {
  if (cycleRunning) {
    console.warn('Monitoring: previous cycle still running, skipping this tick');
    return;
  }
  cycleRunning = true;
  try {
    await runMonitoringCycle();
  } catch (error) {
    console.error('Monitoring cycle failed:', error?.name || 'UnknownError');
  } finally {
    cycleRunning = false;
  }
}

try {
  await mongoose.connect(MONGO_URI);
  console.log('MongoDB connected');
} catch (error) {
  console.error('Fatal: MongoDB connection failed:', error.message);
  process.exit(1);
}

const server = app.listen(Number(PORT), () =>
  console.log(`CloudPulse API listening on port ${PORT}`),
);

// Run the first monitoring cycle immediately, then every 60 seconds.
const interval = setInterval(() => void runScheduledCycle(), 60_000);
void runScheduledCycle();

async function shutdown(signal) {
  console.log(`${signal} received; shutting down gracefully`);
  clearInterval(interval);

  server.close(async () => {
    console.log('HTTP server closed');
    await mongoose.disconnect();
    console.log('MongoDB disconnected');
    process.exit(0);
  });

  // Force exit if graceful shutdown takes longer than 10 seconds.
  setTimeout(() => {
    console.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason?.name || reason);
});

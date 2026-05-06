require('dotenv').config();

const express     = require('express');
const cors        = require('cors');
const helmet      = require('helmet');
const morgan      = require('morgan');
const compression = require('compression');
const rateLimit   = require('express-rate-limit');

const { testConnection } = require('./config/database');
const { errorHandler, notFound, securityHeaders } = require('./middleware');
const routes = require('./routes');
const { startScheduler } = require('./jobs/scheduler');
const logger = require('./config/logger');

const app  = express();
const PORT = process.env.PORT || 8000;

// ─── Security & performance middleware ────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(securityHeaders);
app.use(compression());

// ─── CORS ─────────────────────────────────────────────────────────────────────
app.use(cors({
  origin:      process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
  methods:     ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization','Accept','X-Requested-With'],
  exposedHeaders: ['X-RateLimit-Limit','X-RateLimit-Remaining'],
}));

// ─── Body parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── Request logging ──────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('combined', {
    stream: { write: (msg) => logger.info(msg.trim()) },
    skip: (req) => req.path === '/api/health',
  }));
}

// ─── Global rate limiter ──────────────────────────────────────────────────────
app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  max:      60,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { message: 'Too many requests. Please slow down.' },
}));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api', routes);

// ─── Root ─────────────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({
    app:     'InvoicePro API',
    version: '1.0.0',
    status:  'running',
    docs:    '/api/health',
  });
});

// ─── 404 & Error handlers ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start ────────────────────────────────────────────────────────────────────
async function start() {
  await testConnection();

  app.listen(PORT, () => {
    logger.info(`✓ InvoicePro API running on http://localhost:${PORT}`);
    logger.info(`  Environment: ${process.env.NODE_ENV || 'development'}`);
    logger.info(`  Frontend:    ${process.env.FRONTEND_URL || 'http://localhost:3000'}`);
  });

  // Start background scheduler (recurring invoices, reminders, FX rates)
  if (process.env.NODE_ENV !== 'test') {
    startScheduler();
    logger.info('✓ Scheduler started');
  }
}

start().catch((err) => {
  logger.error('Failed to start server:', err);
  process.exit(1);
});

module.exports = app;

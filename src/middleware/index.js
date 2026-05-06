const { verifyToken }  = require('../utils/helpers');
const { queryOne }     = require('../config/database');
const logger           = require('../config/logger');

// ─── Authenticate user ────────────────────────────────────────────────────────
async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Unauthenticated. Please log in.' });
    }

    const token   = authHeader.slice(7);
    let decoded;
    try {
      decoded = verifyToken(token);
    } catch {
      return res.status(401).json({ message: 'Token invalid or expired.' });
    }

    // Verify token exists in DB and is not expired
    const tokenRow = await queryOne(
      'SELECT * FROM personal_access_tokens WHERE id = ? AND tokenable_id = ?',
      [decoded.tokenId, decoded.userId]
    );
    if (!tokenRow) {
      return res.status(401).json({ message: 'Token not found. Please log in again.' });
    }
    if (tokenRow.expires_at && new Date(tokenRow.expires_at) < new Date()) {
      return res.status(401).json({ message: 'Token expired. Please log in again.' });
    }

    // Get full user + tenant
    const user = await queryOne(
      `SELECT u.*,
              t.id               AS tenant_id,
              t.name             AS tenant_name,
              t.slug             AS tenant_slug,
              t.plan,
              t.status           AS tenant_status,
              t.trial_ends_at,
              t.default_currency,
              t.invoice_prefix,
              t.tax_rate,
              t.tax_label,
              t.payment_terms,
              t.invoice_footer
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
       WHERE u.id = ? AND u.is_active = 1 AND u.deleted_at IS NULL
       LIMIT 1`,
      [decoded.userId]
    );

    if (!user) {
      return res.status(401).json({ message: 'User not found or inactive.' });
    }

    // Update last used timestamp
    await queryOne(
      'UPDATE personal_access_tokens SET last_used_at = NOW() WHERE id = ?',
      [tokenRow.id]
    );

    req.user    = user;
    req.tokenId = tokenRow.id;
    return next();
  } catch (err) {
    logger.error('authenticate middleware error: ' + err.message);
    return res.status(500).json({ message: 'Authentication error.' });
  }
}

// ─── Ensure tenant is active ──────────────────────────────────────────────────
function requireActiveTenant(req, res, next) {
  const { tenant_status, trial_ends_at } = req.user;

  if (tenant_status === 'active') return next();

  if (tenant_status === 'trial') {
    if (!trial_ends_at || new Date(trial_ends_at) > new Date()) return next();
    return res.status(403).json({ message: 'Your trial has expired. Please upgrade to continue.' });
  }

  if (tenant_status === 'suspended') {
    return res.status(403).json({ message: 'Your account is suspended. Please contact support.' });
  }

  return res.status(403).json({ message: 'Your subscription is inactive.' });
}

// ─── Admin token auth ─────────────────────────────────────────────────────────
async function authenticateAdmin(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'Unauthenticated.' });
    }

    const token = authHeader.slice(7);
    let decoded;
    try {
      decoded = verifyToken(token);
    } catch {
      return res.status(401).json({ message: 'Token invalid or expired.' });
    }

    if (decoded.type !== 'admin') {
      return res.status(403).json({ message: 'Admin token required.' });
    }

    const tokenRow = await queryOne(
      'SELECT * FROM personal_access_tokens WHERE id = ? AND tokenable_id = ?',
      [decoded.tokenId, decoded.userId]
    );
    if (!tokenRow) {
      return res.status(401).json({ message: 'Token not found. Please log in again.' });
    }
    if (tokenRow.expires_at && new Date(tokenRow.expires_at) < new Date()) {
      return res.status(401).json({ message: 'Admin session expired. Please log in again.' });
    }

    const user = await queryOne(
      'SELECT * FROM users WHERE id = ? AND is_system_admin = 1 AND deleted_at IS NULL LIMIT 1',
      [decoded.userId]
    );
    if (!user) {
      return res.status(403).json({ message: 'Admin access only.' });
    }

    await queryOne(
      'UPDATE personal_access_tokens SET last_used_at = NOW() WHERE id = ?',
      [tokenRow.id]
    );

    req.user    = user;
    req.tokenId = tokenRow.id;
    return next();
  } catch (err) {
    logger.error('authenticateAdmin error: ' + err.message);
    return res.status(401).json({ message: 'Token invalid or expired.' });
  }
}

// ─── Security headers ─────────────────────────────────────────────────────────
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.removeHeader('X-Powered-By');
  return next();
}

// ─── Error handler ────────────────────────────────────────────────────────────
function errorHandler(err, req, res, next) {
  logger.error(err.message + (err.stack ? '\n' + err.stack : ''));

  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(422).json({ message: 'A record with that value already exists.' });
  }

  const status  = err.status || 500;
  const message = (process.env.NODE_ENV === 'production' && status === 500)
    ? 'Server error. Please try again later.'
    : err.message;

  return res.status(status).json({ message });
}

// ─── 404 ──────────────────────────────────────────────────────────────────────
function notFound(req, res) {
  return res.status(404).json({ message: `Route ${req.method} ${req.path} not found.` });
}

module.exports = {
  authenticate,
  requireActiveTenant,
  authenticateAdmin,
  securityHeaders,
  errorHandler,
  notFound,
};

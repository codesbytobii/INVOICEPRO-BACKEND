const { query, queryOne, pool } = require('../config/database');
const {
  hashPassword, comparePassword,
  generateToken, makeSlug, daysFromNow
} = require('../utils/helpers');
const { validationResult } = require('express-validator');
const logger = require('../config/logger');

// Helper: create + store a token, return signed JWT
async function createToken(userId, name, type, hoursValid = 24) {
  const expiresAt = new Date(Date.now() + hoursValid * 60 * 60 * 1000);
  await query(
    'DELETE FROM personal_access_tokens WHERE tokenable_id = ? AND name = ?',
    [userId, name]
  );
  const [result] = await pool.execute(
    `INSERT INTO personal_access_tokens
       (tokenable_type, tokenable_id, name, token, abilities, expires_at, created_at, updated_at)
     VALUES ('User', ?, ?, UUID(), ?, ?, NOW(), NOW())`,
    [userId, name, JSON.stringify([type]), expiresAt]
  );
  return generateToken({ userId, tokenId: result.insertId, type }, `${hoursValid}h`);
}

// POST /api/auth/register
async function register(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });
    }
    const { first_name, last_name, business_name, email, password, plan = 'starter', currency = 'USD' } = req.body;

    const existing = await queryOne('SELECT id FROM users WHERE email = ? AND deleted_at IS NULL', [email]);
    if (existing) {
      return res.status(422).json({ message: 'Validation failed.', errors: { email: { msg: 'An account with this email already exists.' } } });
    }

    const [tRes] = await pool.execute(
      `INSERT INTO tenants (name, slug, email, plan, status, trial_ends_at, default_currency, invoice_prefix, tax_rate, tax_label, payment_terms, invoice_footer, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'trial', ?, ?, 'INV-', 0, 'Tax', 'Net 30', 'Thank you for your business!', NOW(), NOW())`,
      [business_name, makeSlug(business_name), email, plan, daysFromNow(14), currency]
    );
    const tenantId = tRes.insertId;

    const [uRes] = await pool.execute(
      `INSERT INTO users (tenant_id, first_name, last_name, email, password, role, is_active, email_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'owner', 1, NOW(), NOW(), NOW())`,
      [tenantId, first_name, last_name, email, await hashPassword(password)]
    );
    const userId = uRes.insertId;

    const token  = await createToken(userId, 'auth-token', 'user', 24);
    const user   = await queryOne('SELECT id, first_name, last_name, email, role FROM users WHERE id = ?', [userId]);
    const tenant = await queryOne('SELECT * FROM tenants WHERE id = ?', [tenantId]);

    logger.info(`Registered: ${email}`);
    return res.status(201).json({ message: 'Account created successfully.', token, user, tenant });
  } catch (err) { next(err); }
}

// POST /api/auth/login
async function login(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });
    }
    const { email, password } = req.body;

    const user = await queryOne(
      `SELECT u.id, u.tenant_id, u.first_name, u.last_name, u.email, u.password,
              u.role, u.is_active, u.email_verified_at, u.last_login_at,
              t.id AS t_id, t.name AS t_name, t.slug AS t_slug,
              t.plan AS t_plan, t.status AS t_status, t.trial_ends_at,
              t.default_currency, t.invoice_prefix, t.tax_rate,
              t.tax_label, t.payment_terms, t.invoice_footer
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
       WHERE u.email = ? AND u.deleted_at IS NULL LIMIT 1`,
      [email]
    );

    if (!user || !(await comparePassword(password, user.password))) {
      return res.status(422).json({ message: 'Validation failed.', errors: { email: { msg: 'The provided credentials are incorrect.' } } });
    }

    if (!user.is_active) {
      return res.status(403).json({ message: 'Your account has been suspended. Contact support.' });
    }

    const ts = user.t_status;
    if (ts === 'suspended' || ts === 'cancelled') {
      return res.status(403).json({ message: 'Your subscription is inactive. Please renew.' });
    }
    if (ts === 'trial' && user.trial_ends_at && new Date(user.trial_ends_at) < new Date()) {
      return res.status(403).json({ message: 'Your trial has expired. Please upgrade.' });
    }

    const token = await createToken(user.id, 'auth-token', 'user', 24);
    await query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
    logger.info(`Login: ${email}`);

    return res.json({
      token,
      user: {
        id: user.id, first_name: user.first_name, last_name: user.last_name,
        full_name: `${user.first_name} ${user.last_name}`,
        email: user.email, role: user.role,
        email_verified_at: user.email_verified_at,
        last_login_at: user.last_login_at,
      },
      tenant: {
        id: user.tenant_id, name: user.t_name, slug: user.t_slug,
        plan: user.t_plan, status: user.t_status,
        trial_ends_at: user.trial_ends_at,
        default_currency: user.default_currency,
        invoice_prefix: user.invoice_prefix,
        tax_rate: user.tax_rate, tax_label: user.tax_label,
        payment_terms: user.payment_terms, invoice_footer: user.invoice_footer,
      },
    });
  } catch (err) { next(err); }
}

// POST /api/auth/logout
async function logout(req, res, next) {
  try {
    if (req.tokenId) await query('DELETE FROM personal_access_tokens WHERE id = ?', [req.tokenId]);
    return res.json({ message: 'Logged out successfully.' });
  } catch (err) { next(err); }
}

// GET /api/auth/me
async function me(req, res) {
  const u = req.user;
  return res.json({
    user: { id: u.id, first_name: u.first_name, last_name: u.last_name, full_name: `${u.first_name} ${u.last_name}`, email: u.email, role: u.role },
    tenant: { id: u.tenant_id, name: u.tenant_name, slug: u.tenant_slug, plan: u.plan, status: u.tenant_status, trial_ends_at: u.trial_ends_at, default_currency: u.default_currency, invoice_prefix: u.invoice_prefix, tax_rate: u.tax_rate, tax_label: u.tax_label, payment_terms: u.payment_terms },
  });
}

// POST /api/auth/forgot-password
async function forgotPassword(req, res, next) {
  try {
    const { email } = req.body;
    const user = await queryOne('SELECT id FROM users WHERE email = ? AND deleted_at IS NULL', [email]);
    if (user) logger.info(`Password reset requested for: ${email}`);
    return res.json({ message: 'If that email exists, a reset link has been sent.' });
  } catch (err) { next(err); }
}

// POST /api/admin/login
async function adminLogin(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });
    }
    const { email, password } = req.body;

    const user = await queryOne(
      'SELECT * FROM users WHERE email = ? AND is_system_admin = 1 AND deleted_at IS NULL LIMIT 1',
      [email]
    );

    if (!user || !(await comparePassword(password, user.password))) {
      return res.status(422).json({ message: 'Validation failed.', errors: { email: { msg: 'Invalid admin credentials.' } } });
    }

    const token = await createToken(user.id, 'admin-token', 'admin', 8);
    await query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
    logger.info(`Admin login: ${email}`);

    return res.json({ token, user: { id: user.id, name: `${user.first_name} ${user.last_name}`, email: user.email } });
  } catch (err) { next(err); }
}

module.exports = { register, login, logout, me, forgotPassword, adminLogin };

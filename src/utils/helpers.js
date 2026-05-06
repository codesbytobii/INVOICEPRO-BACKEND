const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const slugify  = require('slugify');
const { v4: uuidv4 } = require('uuid');

// ─── Password ────────────────────────────────────────────────────────────────

async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

async function comparePassword(password, hash) {
  return bcrypt.compare(password, hash);
}

// ─── JWT ─────────────────────────────────────────────────────────────────────

function generateToken(payload, expiresIn = process.env.JWT_EXPIRES_IN || '24h') {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn });
}

function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

// ─── Slug ────────────────────────────────────────────────────────────────────

function makeSlug(name) {
  const base   = slugify(name, { lower: true, strict: true });
  const random = Math.random().toString(36).slice(2, 7);
  return `${base}-${random}`;
}

// ─── Currency ────────────────────────────────────────────────────────────────

const CURRENCY_SYMBOLS = { USD: '$', NGN: '₦', GBP: '£', EUR: '€', GHS: 'GH₵', KES: 'KSh', ZAR: 'R' };

function formatCurrency(amount, currency = 'USD') {
  const sym = CURRENCY_SYMBOLS[currency] || '$';
  return `${sym}${parseFloat(amount).toFixed(2)}`;
}

// ─── Invoice number ──────────────────────────────────────────────────────────

function buildInvoiceNumber(prefix, lastInt) {
  const next = (lastInt || 0) + 1;
  return `${prefix || 'INV-'}${String(next).padStart(4, '0')}`;
}

// ─── Pagination ──────────────────────────────────────────────────────────────

function paginate(page, perPage) {
  const p   = Math.max(1, parseInt(page)   || 1);
  const pp  = Math.min(100, parseInt(perPage) || 20);
  return { limit: pp, offset: (p - 1) * pp, page: p, perPage: pp };
}

function paginatedResponse(data, total, page, perPage) {
  return {
    data,
    meta: {
      current_page: page,
      per_page:     perPage,
      total:        total,
      last_page:    Math.ceil(total / perPage),
    },
  };
}

// ─── Date helpers ────────────────────────────────────────────────────────────

function today() {
  return new Date().toISOString().slice(0, 10);
}

function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

// ─── Misc ────────────────────────────────────────────────────────────────────

function uuid() { return uuidv4(); }

function pick(obj, keys) {
  return keys.reduce((acc, k) => { if (k in obj) acc[k] = obj[k]; return acc; }, {});
}

module.exports = {
  hashPassword, comparePassword,
  generateToken, verifyToken,
  makeSlug, formatCurrency,
  buildInvoiceNumber, paginate, paginatedResponse,
  today, daysFromNow, uuid, pick,
  CURRENCY_SYMBOLS,
};

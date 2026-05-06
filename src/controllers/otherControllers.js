// ─── CLIENT CONTROLLER ────────────────────────────────────────────────────────
const { query, queryOne, transaction } = require('../config/database');
const { paginate, paginatedResponse }  = require('../utils/helpers');
const { validationResult }             = require('express-validator');

// GET /api/clients
async function clientIndex(req, res, next) {
  try {
    const { limit, offset, page, perPage } = paginate(req.query.page, req.query.per_page);
    const tenantId = req.user.tenant_id;
    const { search, is_active } = req.query;

    let where = 'WHERE c.tenant_id = ? AND c.deleted_at IS NULL';
    const params = [tenantId];
    if (search)    { where += ' AND (c.name LIKE ? OR c.email LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
    if (is_active !== undefined) { where += ' AND c.is_active = ?'; params.push(is_active === 'true' ? 1 : 0); }

    const countRow = await queryOne(`SELECT COUNT(*) as total FROM clients c ${where}`, params);

    const rows = await query(
      `SELECT c.*,
         COUNT(i.id) as invoices_count,
         COALESCE(SUM(CASE WHEN i.status = 'paid' THEN i.total_amount ELSE 0 END), 0) as total_invoiced,
         COALESCE(SUM(CASE WHEN i.status IN ('pending','overdue') THEN i.amount_due ELSE 0 END), 0) as outstanding
       FROM clients c
       LEFT JOIN invoices i ON i.client_id = c.id AND i.deleted_at IS NULL
       ${where}
       GROUP BY c.id
       ORDER BY c.name ASC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json(paginatedResponse(rows.map(formatClient), countRow.total, page, perPage));
  } catch (err) { next(err); }
}

async function clientShow(req, res, next) {
  try {
    const client = await queryOne(
      `SELECT c.*, COUNT(i.id) as invoices_count FROM clients c
       LEFT JOIN invoices i ON i.client_id = c.id AND i.deleted_at IS NULL
       WHERE c.id = ? AND c.tenant_id = ? AND c.deleted_at IS NULL GROUP BY c.id`,
      [req.params.id, req.user.tenant_id]
    );
    if (!client) return res.status(404).json({ message: 'Client not found.' });
    res.json({ data: formatClient(client) });
  } catch (err) { next(err); }
}

async function clientStore(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });

    const tenantId = req.user.tenant_id;
    if (req.user.plan === 'starter') {
      const row = await queryOne('SELECT COUNT(*) as c FROM clients WHERE tenant_id = ? AND deleted_at IS NULL', [tenantId]);
      if (row.c >= 5) return res.status(403).json({ message: 'Client limit reached. Please upgrade your plan.' });
    }

    const { name, email, phone, address, city, state, country, postal_code, currency = 'USD', tax_number, notes } = req.body;
    const [r] = await require('../config/database').pool.execute(
      'INSERT INTO clients (tenant_id, name, email, phone, address, city, state, country, postal_code, currency, tax_number, notes, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW(), NOW())',
      [tenantId, name, email, phone || null, address || null, city || null, state || null, country || null, postal_code || null, currency, tax_number || null, notes || null]
    );
    const client = await queryOne('SELECT * FROM clients WHERE id = ?', [r.insertId]);
    res.status(201).json({ data: formatClient(client) });
  } catch (err) { next(err); }
}

async function clientUpdate(req, res, next) {
  try {
    const client = await queryOne('SELECT * FROM clients WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!client) return res.status(404).json({ message: 'Client not found.' });
    const { name, email, phone, address, city, country, currency, is_active, notes } = req.body;
    await query(
      'UPDATE clients SET name = COALESCE(?, name), email = COALESCE(?, email), phone = ?, address = ?, city = ?, country = ?, currency = COALESCE(?, currency), is_active = COALESCE(?, is_active), notes = ?, updated_at = NOW() WHERE id = ?',
      [name || null, email || null, phone || null, address || null, city || null, country || null, currency || null, is_active ?? null, notes || null, client.id]
    );
    const updated = await queryOne('SELECT * FROM clients WHERE id = ?', [client.id]);
    res.json({ data: formatClient(updated) });
  } catch (err) { next(err); }
}

async function clientDestroy(req, res, next) {
  try {
    const client = await queryOne('SELECT * FROM clients WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!client) return res.status(404).json({ message: 'Client not found.' });
    const outstanding = await queryOne('SELECT COUNT(*) as c FROM invoices WHERE client_id = ? AND status IN (?,?) AND deleted_at IS NULL', [client.id, 'pending', 'overdue']);
    if (outstanding.c > 0) return res.status(422).json({ message: 'Cannot delete client with outstanding invoices.' });
    await query('UPDATE clients SET deleted_at = NOW() WHERE id = ?', [client.id]);
    res.json({ message: 'Client deleted.' });
  } catch (err) { next(err); }
}

function formatClient(c) {
  return {
    id: c.id, name: c.name, email: c.email, phone: c.phone,
    address: c.address, city: c.city, state: c.state, country: c.country,
    currency: c.currency, is_active: !!c.is_active,
    invoices_count: parseInt(c.invoices_count) || 0,
    total_invoiced:  parseFloat(c.total_invoiced)  || 0,
    outstanding:     parseFloat(c.outstanding)      || 0,
    created_at: c.created_at,
  };
}

// ─── RECURRING CONTROLLER ─────────────────────────────────────────────────────

async function recurringIndex(req, res, next) {
  try {
    const { limit, offset, page, perPage } = paginate(req.query.page, req.query.per_page);
    const tenantId = req.user.tenant_id;
    const countRow = await queryOne('SELECT COUNT(*) as total FROM recurring_schedules WHERE tenant_id = ? AND deleted_at IS NULL', [tenantId]);
    const rows = await query(
      `SELECT r.*, c.name as client_name FROM recurring_schedules r
       LEFT JOIN clients c ON c.id = r.client_id
       WHERE r.tenant_id = ? AND r.deleted_at IS NULL
       ORDER BY r.next_run_at ASC LIMIT ? OFFSET ?`,
      [tenantId, limit, offset]
    );
    res.json(paginatedResponse(rows.map(r => ({
      ...r,
      amount: parseFloat(r.amount),
      client: r.client_name ? { id: r.client_id, name: r.client_name } : null,
    })), countRow.total, page, perPage));
  } catch (err) { next(err); }
}

async function recurringStore(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });

    if (req.user.plan === 'starter') return res.status(403).json({ message: 'Recurring invoices require a Growth or Enterprise plan.' });

    const { client_id, description, amount, currency, tax_rate = 0, frequency, next_run_at, ends_at } = req.body;
    const [r] = await require('../config/database').pool.execute(
      'INSERT INTO recurring_schedules (tenant_id, client_id, description, amount, currency, tax_rate, frequency, next_run_at, ends_at, is_active, sent_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, NOW(), NOW())',
      [req.user.tenant_id, client_id, description, amount, currency, tax_rate, frequency, next_run_at, ends_at || null]
    );
    const schedule = await queryOne('SELECT r.*, c.name as client_name FROM recurring_schedules r LEFT JOIN clients c ON c.id = r.client_id WHERE r.id = ?', [r.insertId]);
    res.status(201).json({ data: schedule });
  } catch (err) { next(err); }
}

async function recurringToggle(req, res, next) {
  try {
    const s = await queryOne('SELECT * FROM recurring_schedules WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!s) return res.status(404).json({ message: 'Schedule not found.' });
    const newActive = s.is_active ? 0 : 1;
    await query('UPDATE recurring_schedules SET is_active = ?, updated_at = NOW() WHERE id = ?', [newActive, s.id]);
    res.json({ message: newActive ? 'Schedule resumed.' : 'Schedule paused.', is_active: !!newActive });
  } catch (err) { next(err); }
}

async function recurringDestroy(req, res, next) {
  try {
    const s = await queryOne('SELECT * FROM recurring_schedules WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!s) return res.status(404).json({ message: 'Schedule not found.' });
    await query('UPDATE recurring_schedules SET deleted_at = NOW() WHERE id = ?', [s.id]);
    res.json({ message: 'Schedule deleted.' });
  } catch (err) { next(err); }
}

// ─── REPORT CONTROLLER ────────────────────────────────────────────────────────

async function reportDashboard(req, res, next) {
  try {
    const tenantId = req.user.tenant_id;

    const [totalRev, outstanding, invoiceCount, activeClients, overdueCount, paidThisMonth] = await Promise.all([
      queryOne(`SELECT COALESCE(SUM(total_amount),0) as v FROM invoices WHERE tenant_id=? AND status='paid' AND deleted_at IS NULL`, [tenantId]),
      queryOne(`SELECT COALESCE(SUM(amount_due),0) as v FROM invoices WHERE tenant_id=? AND status IN ('pending','overdue') AND deleted_at IS NULL`, [tenantId]),
      queryOne(`SELECT COUNT(*) as v FROM invoices WHERE tenant_id=? AND deleted_at IS NULL`, [tenantId]),
      queryOne(`SELECT COUNT(*) as v FROM clients WHERE tenant_id=? AND is_active=1 AND deleted_at IS NULL`, [tenantId]),
      queryOne(`SELECT COUNT(*) as v FROM invoices WHERE tenant_id=? AND status='overdue' AND deleted_at IS NULL`, [tenantId]),
      queryOne(`SELECT COALESCE(SUM(total_amount),0) as v FROM invoices WHERE tenant_id=? AND status='paid' AND MONTH(paid_at)=MONTH(NOW()) AND YEAR(paid_at)=YEAR(NOW())`, [tenantId]),
    ]);

    const monthlyRevenue = await query(
      `SELECT YEAR(paid_at) as year, MONTH(paid_at) as month, SUM(total_amount) as total
       FROM invoices WHERE tenant_id=? AND status='paid' AND paid_at IS NOT NULL AND deleted_at IS NULL
       GROUP BY YEAR(paid_at), MONTH(paid_at) ORDER BY year, month`,
      [tenantId]
    );

    const recentInvoices = await query(
      `SELECT i.*, c.name as client_name, c.email as client_email FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.tenant_id=? AND i.deleted_at IS NULL ORDER BY i.created_at DESC LIMIT 5`,
      [tenantId]
    );

    const topClients = await query(
      `SELECT c.id, c.name, c.email, COALESCE(SUM(i.total_amount),0) as total_paid
       FROM clients c LEFT JOIN invoices i ON i.client_id=c.id AND i.status='paid' AND i.deleted_at IS NULL
       WHERE c.tenant_id=? AND c.deleted_at IS NULL GROUP BY c.id ORDER BY total_paid DESC LIMIT 5`,
      [tenantId]
    );

    res.json({
      total_revenue:   parseFloat(totalRev.v),
      outstanding:     parseFloat(outstanding.v),
      invoices_count:  parseInt(invoiceCount.v),
      active_clients:  parseInt(activeClients.v),
      overdue_count:   parseInt(overdueCount.v),
      paid_this_month: parseFloat(paidThisMonth.v),
      monthly_revenue: monthlyRevenue.map(r => ({ year: r.year, month: r.month, total: parseFloat(r.total) })),
      recent_invoices: recentInvoices.map(i => ({
        id: i.id, invoice_number: i.invoice_number, status: i.status,
        currency: i.currency, total_amount: parseFloat(i.total_amount),
        due_date: i.due_date?.toString().slice(0,10),
        client: { id: i.client_id, name: i.client_name, email: i.client_email },
      })),
      top_clients: topClients.map(c => ({ id: c.id, name: c.name, email: c.email, total_paid: parseFloat(c.total_paid) })),
    });
  } catch (err) { next(err); }
}

async function reportRevenue(req, res, next) {
  try {
    const tenantId = req.user.tenant_id;
    const from = req.query.from || new Date(Date.now() - 365 * 86400000).toISOString().slice(0,10);
    const to   = req.query.to   || new Date().toISOString().slice(0,10);

    const [collected, avgVal, paid, total] = await Promise.all([
      queryOne(`SELECT COALESCE(SUM(total_amount),0) as v FROM invoices WHERE tenant_id=? AND status='paid' AND paid_at BETWEEN ? AND ? AND deleted_at IS NULL`, [tenantId, from, to]),
      queryOne(`SELECT COALESCE(AVG(total_amount),0) as v FROM invoices WHERE tenant_id=? AND issue_date BETWEEN ? AND ? AND deleted_at IS NULL`, [tenantId, from, to]),
      queryOne(`SELECT COUNT(*) as v FROM invoices WHERE tenant_id=? AND status='paid' AND issue_date BETWEEN ? AND ? AND deleted_at IS NULL`, [tenantId, from, to]),
      queryOne(`SELECT COUNT(*) as v FROM invoices WHERE tenant_id=? AND status NOT IN ('draft','void') AND issue_date BETWEEN ? AND ? AND deleted_at IS NULL`, [tenantId, from, to]),
    ]);

    const avgDays = await queryOne(
      `SELECT COALESCE(AVG(DATEDIFF(paid_at, issue_date)),0) as v FROM invoices WHERE tenant_id=? AND status='paid' AND issue_date BETWEEN ? AND ? AND deleted_at IS NULL`,
      [tenantId, from, to]
    );

    const byClient = await query(
      `SELECT c.id, c.name, COALESCE(SUM(i.total_amount),0) as revenue
       FROM clients c JOIN invoices i ON i.client_id=c.id
       WHERE i.tenant_id=? AND i.status='paid' AND i.paid_at BETWEEN ? AND ? AND i.deleted_at IS NULL
       GROUP BY c.id ORDER BY revenue DESC LIMIT 10`,
      [tenantId, from, to]
    );

    const byMonth = await query(
      `SELECT YEAR(paid_at) as year, MONTH(paid_at) as month, SUM(total_amount) as total
       FROM invoices WHERE tenant_id=? AND status='paid' AND paid_at BETWEEN ? AND ? AND deleted_at IS NULL
       GROUP BY YEAR(paid_at), MONTH(paid_at) ORDER BY year, month`,
      [tenantId, from, to]
    );

    res.json({
      total_collected:   parseFloat(collected.v),
      avg_invoice_value: parseFloat(avgVal.v),
      collection_rate:   total.v > 0 ? parseFloat(((paid.v / total.v) * 100).toFixed(1)) : 0,
      avg_days_to_pay:   parseFloat(avgDays.v).toFixed(1),
      by_client: byClient.map(c => ({ id: c.id, name: c.name, revenue: parseFloat(c.revenue) })),
      by_month:  byMonth.map(r => ({ year: r.year, month: r.month, total: parseFloat(r.total) })),
    });
  } catch (err) { next(err); }
}

async function reportAging(req, res, next) {
  try {
    const tenantId = req.user.tenant_id;
    const bucketSQL = (min, max) =>
      queryOne(`SELECT COUNT(*) as count, COALESCE(SUM(amount_due),0) as amount FROM invoices WHERE tenant_id=? AND status IN ('pending','overdue') AND DATEDIFF(NOW(), due_date) BETWEEN ? AND ? AND deleted_at IS NULL`, [tenantId, min, max]);

    const [current, b1, b2, b3, b4] = await Promise.all([
      bucketSQL(-9999, 0), bucketSQL(1,30), bucketSQL(31,60), bucketSQL(61,90), bucketSQL(91,9999)
    ]);

    const invoices = await query(
      `SELECT i.id, i.invoice_number, c.name as client, i.amount_due, i.due_date, i.status,
              DATEDIFF(NOW(), i.due_date) as days_overdue
       FROM invoices i LEFT JOIN clients c ON c.id=i.client_id
       WHERE i.tenant_id=? AND i.status IN ('pending','overdue') AND i.deleted_at IS NULL
       ORDER BY i.due_date ASC`,
      [tenantId]
    );

    res.json({
      buckets: {
        current:  { count: parseInt(current.count), amount: parseFloat(current.amount) },
        '1_30':   { count: parseInt(b1.count),      amount: parseFloat(b1.amount) },
        '31_60':  { count: parseInt(b2.count),      amount: parseFloat(b2.amount) },
        '61_90':  { count: parseInt(b3.count),      amount: parseFloat(b3.amount) },
        over_90:  { count: parseInt(b4.count),      amount: parseFloat(b4.amount) },
      },
      invoices: invoices.map(i => ({
        id: i.id, invoice_number: i.invoice_number, client: i.client,
        amount_due: parseFloat(i.amount_due),
        due_date: i.due_date?.toString().slice(0,10),
        days_overdue: parseInt(i.days_overdue),
        status: i.status,
      })),
    });
  } catch (err) { next(err); }
}

async function reportCurrency(req, res, next) {
  try {
    const tenantId = req.user.tenant_id;
    const rows = await query(
      `SELECT currency, COUNT(*) as invoice_count,
              COALESCE(SUM(total_amount),0) as total_native,
              COALESCE(SUM(CASE WHEN status='paid' THEN total_amount ELSE 0 END),0) as paid_native
       FROM invoices WHERE tenant_id=? AND deleted_at IS NULL
       GROUP BY currency`,
      [tenantId]
    );
    res.json({
      breakdown: rows.map(r => ({
        currency:      r.currency,
        invoice_count: parseInt(r.invoice_count),
        total_native:  parseFloat(r.total_native),
        paid_native:   parseFloat(r.paid_native),
        collection_pct: r.total_native > 0 ? parseFloat(((r.paid_native / r.total_native) * 100).toFixed(1)) : 0,
      })),
    });
  } catch (err) { next(err); }
}

// ─── ADMIN CONTROLLER ─────────────────────────────────────────────────────────

async function adminStats(req, res, next) {
  try {
    const [total, active, trial, suspended, newThisMonth, byPlan] = await Promise.all([
      queryOne('SELECT COUNT(*) as v FROM tenants WHERE deleted_at IS NULL'),
      queryOne("SELECT COUNT(*) as v FROM tenants WHERE status='active' AND deleted_at IS NULL"),
      queryOne("SELECT COUNT(*) as v FROM tenants WHERE status='trial' AND deleted_at IS NULL"),
      queryOne("SELECT COUNT(*) as v FROM tenants WHERE status='suspended' AND deleted_at IS NULL"),
      queryOne('SELECT COUNT(*) as v FROM tenants WHERE MONTH(created_at)=MONTH(NOW()) AND YEAR(created_at)=YEAR(NOW()) AND deleted_at IS NULL'),
      query("SELECT plan, COUNT(*) as count FROM tenants WHERE deleted_at IS NULL GROUP BY plan"),
    ]);

    const signupByMonth = await query(
      `SELECT YEAR(created_at) as year, MONTH(created_at) as month, COUNT(*) as count
       FROM tenants WHERE created_at >= DATE_SUB(NOW(), INTERVAL 12 MONTH) AND deleted_at IS NULL
       GROUP BY YEAR(created_at), MONTH(created_at) ORDER BY year, month`
    );

    const planMap = {};
    byPlan.forEach(r => { planMap[r.plan] = parseInt(r.count); });
    const mrr = (planMap['growth'] || 0) * 29;

    res.json({
      total_tenants: parseInt(total.v),
      active:        parseInt(active.v),
      on_trial:      parseInt(trial.v),
      suspended:     parseInt(suspended.v),
      new_this_month:parseInt(newThisMonth.v),
      mrr,
      by_plan:       planMap,
      signup_by_month: signupByMonth.map(r => ({ year: r.year, month: r.month, count: parseInt(r.count) })),
    });
  } catch (err) { next(err); }
}

async function adminTenants(req, res, next) {
  try {
    const { limit, offset, page, perPage } = paginate(req.query.page, req.query.per_page);
    const { search, status, plan } = req.query;

    let where = 'WHERE t.deleted_at IS NULL';
    const params = [];
    if (search) { where += ' AND (t.name LIKE ? OR t.email LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
    if (status) { where += ' AND t.status = ?'; params.push(status); }
    if (plan)   { where += ' AND t.plan = ?';   params.push(plan); }

    const countRow = await queryOne(`SELECT COUNT(*) as total FROM tenants t ${where}`, params);
    const rows = await query(
      `SELECT t.*, COUNT(DISTINCT i.id) as invoices_count, COUNT(DISTINCT u.id) as users_count
       FROM tenants t
       LEFT JOIN invoices i ON i.tenant_id = t.id AND i.deleted_at IS NULL
       LEFT JOIN users u ON u.tenant_id = t.id AND u.deleted_at IS NULL
       ${where} GROUP BY t.id ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    res.json(paginatedResponse(rows, countRow.total, page, perPage));
  } catch (err) { next(err); }
}

async function adminShowTenant(req, res, next) {
  try {
    const tenant = await queryOne('SELECT * FROM tenants WHERE id = ? AND deleted_at IS NULL', [req.params.id]);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found.' });
    const [invoiceCount, revenue, outstanding, users] = await Promise.all([
      queryOne('SELECT COUNT(*) as v FROM invoices WHERE tenant_id=? AND deleted_at IS NULL', [tenant.id]),
      queryOne("SELECT COALESCE(SUM(total_amount),0) as v FROM invoices WHERE tenant_id=? AND status='paid' AND deleted_at IS NULL", [tenant.id]),
      queryOne("SELECT COALESCE(SUM(amount_due),0) as v FROM invoices WHERE tenant_id=? AND status IN ('pending','overdue') AND deleted_at IS NULL", [tenant.id]),
      query('SELECT id, first_name, last_name, email, role, last_login_at FROM users WHERE tenant_id=? AND deleted_at IS NULL', [tenant.id]),
    ]);
    res.json({ ...tenant, invoices_count: parseInt(invoiceCount.v), total_revenue: parseFloat(revenue.v), outstanding: parseFloat(outstanding.v), users });
  } catch (err) { next(err); }
}

async function adminSuspend(req, res, next) {
  try {
    const tenant = await queryOne('SELECT * FROM tenants WHERE id = ? AND deleted_at IS NULL', [req.params.id]);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found.' });
    if (tenant.status === 'suspended') return res.status(422).json({ message: 'Already suspended.' });
    await query("UPDATE tenants SET status='suspended', updated_at=NOW() WHERE id=?", [tenant.id]);
    res.json({ message: `${tenant.name} suspended.` });
  } catch (err) { next(err); }
}

async function adminReactivate(req, res, next) {
  try {
    const tenant = await queryOne('SELECT * FROM tenants WHERE id = ? AND deleted_at IS NULL', [req.params.id]);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found.' });
    await query("UPDATE tenants SET status='active', updated_at=NOW() WHERE id=?", [tenant.id]);
    res.json({ message: `${tenant.name} reactivated.` });
  } catch (err) { next(err); }
}

module.exports = {
  clientIndex, clientShow, clientStore, clientUpdate, clientDestroy,
  recurringIndex, recurringStore, recurringToggle, recurringDestroy,
  reportDashboard, reportRevenue, reportAging, reportCurrency,
  adminStats, adminTenants, adminShowTenant, adminSuspend, adminReactivate,
};

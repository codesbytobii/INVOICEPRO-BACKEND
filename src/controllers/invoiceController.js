const { query, queryOne, transaction, pool } = require('../config/database');
const { paginate, paginatedResponse, buildInvoiceNumber } = require('../utils/helpers');
const { validationResult } = require('express-validator');
const logger = require('../config/logger');

async function getNextInvoiceNumber(tenantId, prefix) {
  const row = await queryOne('SELECT MAX(invoice_number_int) as last FROM invoices WHERE tenant_id = ?', [tenantId]);
  return buildInvoiceNumber(prefix, row?.last || 0);
}

// GET /api/invoices
async function index(req, res, next) {
  try {
    const { limit, offset, page, perPage } = paginate(req.query.page, req.query.per_page);
    const tenantId = req.user.tenant_id;
    const { status, search, client_id, currency } = req.query;

    let where = 'WHERE i.tenant_id = ? AND i.deleted_at IS NULL';
    const params = [tenantId];

    if (status)    { where += ' AND i.status = ?';    params.push(status); }
    if (client_id) { where += ' AND i.client_id = ?'; params.push(client_id); }
    if (currency)  { where += ' AND i.currency = ?';  params.push(currency); }
    if (search)    { where += ' AND (i.invoice_number LIKE ? OR c.name LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }

    const countRow = await queryOne(
      `SELECT COUNT(*) as total FROM invoices i LEFT JOIN clients c ON c.id = i.client_id ${where}`,
      params
    );
    const total = countRow.total;

    const rows = await query(
      `SELECT i.*, c.name as client_name, c.email as client_email, c.currency as client_currency
       FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       ${where}
       ORDER BY i.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json(paginatedResponse(rows.map(formatInvoice), total, page, perPage));
  } catch (err) { next(err); }
}

// GET /api/invoices/export
async function exportCsv(req, res, next) {
  try {
    const tenantId = req.user.tenant_id;
    const { status } = req.query;
    let where = 'WHERE i.tenant_id = ? AND i.deleted_at IS NULL';
    const params = [tenantId];
    if (status) { where += ' AND i.status = ?'; params.push(status); }

    const rows = await query(
      `SELECT i.*, c.name as client_name FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id
       ${where} ORDER BY i.created_at DESC`,
      params
    );

    const headers = ['Invoice #','Client','Currency','Subtotal','Tax Rate (%)','Tax Amount','Total','Paid','Due','Issue Date','Due Date','Status'];
    const lines = [headers.join(',')];
    for (const r of rows) {
      lines.push([
        r.invoice_number, `"${r.client_name||''}"`, r.currency,
        r.subtotal, r.tax_rate, r.tax_amount, r.total_amount,
        r.amount_paid, r.amount_due,
        r.issue_date?.toString().slice(0,10),
        r.due_date?.toString().slice(0,10),
        r.status,
      ].join(','));
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="invoices-${new Date().toISOString().slice(0,10)}.csv"`);
    res.send(lines.join('\n'));
  } catch (err) { next(err); }
}

// GET /api/invoices/:id
async function show(req, res, next) {
  try {
    const invoice = await queryOne(
      `SELECT i.*, c.name as client_name, c.email as client_email, c.address as client_address, c.currency as client_currency
       FROM invoices i LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.id = ? AND i.tenant_id = ? AND i.deleted_at IS NULL`,
      [req.params.id, req.user.tenant_id]
    );
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

    const items = await query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [invoice.id]);
    const payments = await query('SELECT * FROM payments WHERE invoice_id = ? ORDER BY created_at DESC', [invoice.id]);

    res.json({ data: { ...formatInvoice(invoice), items, payments } });
  } catch (err) { next(err); }
}

// POST /api/invoices
async function store(req, res, next) {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(422).json({ message: 'Validation failed.', errors: errors.mapped() });

    const tenant   = req.user;
    const tenantId = tenant.tenant_id;

    // Plan limits
    if (tenant.plan === 'starter') {
      const row = await queryOne(
        'SELECT COUNT(*) as c FROM invoices WHERE tenant_id = ? AND MONTH(created_at) = MONTH(NOW()) AND YEAR(created_at) = YEAR(NOW())',
        [tenantId]
      );
      if (row.c >= 10) return res.status(403).json({ message: 'Monthly invoice limit reached. Please upgrade your plan.' });
    }

    const { client_id, currency, issue_date, due_date, tax_rate = 0, notes, terms, items } = req.body;

    const result = await transaction(async (conn) => {
      const invNum   = await getNextInvoiceNumber(tenantId, tenant.invoice_prefix || 'INV-');
      const invNumInt = parseInt(invNum.replace(/\D/g, '')) || 1;

      const [invRes] = await conn.execute(
        `INSERT INTO invoices (tenant_id, client_id, invoice_number, invoice_number_int, status, currency, tax_rate, subtotal, tax_amount, total_amount, amount_paid, amount_due, issue_date, due_date, notes, terms, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, 0, 0, 0, 0, 0, ?, ?, ?, ?, NOW(), NOW())`,
        [tenantId, client_id, invNum, invNumInt, currency, tax_rate, issue_date, due_date, notes || null, terms || null]
      );
      const invoiceId = invRes.insertId;

      let subtotal = 0;
      for (let i = 0; i < items.length; i++) {
        const { description, quantity, unit_price } = items[i];
        const amount = parseFloat(quantity) * parseFloat(unit_price);
        subtotal += amount;
        await conn.execute(
          'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())',
          [invoiceId, description, quantity, unit_price, amount, i]
        );
      }

      const taxAmount    = parseFloat((subtotal * tax_rate / 100).toFixed(2));
      const totalAmount  = parseFloat((subtotal + taxAmount).toFixed(2));
      await conn.execute(
        'UPDATE invoices SET subtotal = ?, tax_amount = ?, total_amount = ?, amount_due = ? WHERE id = ?',
        [subtotal.toFixed(2), taxAmount, totalAmount, totalAmount, invoiceId]
      );

      return invoiceId;
    });

    const invoice = await queryOne(
      `SELECT i.*, c.name as client_name, c.email as client_email FROM invoices i
       LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = ?`,
      [result]
    );
    const items2 = await query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [result]);

    res.status(201).json({ data: { ...formatInvoice(invoice), items: items2 } });
  } catch (err) { next(err); }
}

// PUT /api/invoices/:id
async function update(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
    if (invoice.status === 'paid') return res.status(422).json({ message: 'Paid invoices cannot be edited.' });

    const { client_id, currency, issue_date, due_date, tax_rate, notes, terms, items } = req.body;

    await transaction(async (conn) => {
      await conn.execute(
        'UPDATE invoices SET client_id = COALESCE(?, client_id), currency = COALESCE(?, currency), issue_date = COALESCE(?, issue_date), due_date = COALESCE(?, due_date), tax_rate = COALESCE(?, tax_rate), notes = ?, terms = ?, updated_at = NOW() WHERE id = ?',
        [client_id || null, currency || null, issue_date || null, due_date || null, tax_rate ?? null, notes || null, terms || null, invoice.id]
      );

      if (items && items.length > 0) {
        await conn.execute('DELETE FROM invoice_items WHERE invoice_id = ?', [invoice.id]);
        let subtotal = 0;
        for (let i = 0; i < items.length; i++) {
          const { description, quantity, unit_price } = items[i];
          const amount = parseFloat(quantity) * parseFloat(unit_price);
          subtotal += amount;
          await conn.execute(
            'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())',
            [invoice.id, description, quantity, unit_price, amount.toFixed(2), i]
          );
        }
        const tr     = tax_rate ?? invoice.tax_rate;
        const taxAmt = parseFloat((subtotal * tr / 100).toFixed(2));
        const total  = parseFloat((subtotal + taxAmt).toFixed(2));
        await conn.execute(
          'UPDATE invoices SET subtotal = ?, tax_amount = ?, total_amount = ?, amount_due = ? WHERE id = ?',
          [subtotal.toFixed(2), taxAmt, total, total, invoice.id]
        );
      }
    });

    const updated = await queryOne(
      'SELECT i.*, c.name as client_name FROM invoices i LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = ?',
      [invoice.id]
    );
    const itemsOut = await query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [invoice.id]);
    res.json({ data: { ...formatInvoice(updated), items: itemsOut } });
  } catch (err) { next(err); }
}

// DELETE /api/invoices/:id
async function destroy(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
    if (invoice.status === 'paid') return res.status(422).json({ message: 'Paid invoices cannot be deleted. Void it instead.' });
    await query('UPDATE invoices SET deleted_at = NOW() WHERE id = ?', [invoice.id]);
    res.json({ message: 'Invoice deleted.' });
  } catch (err) { next(err); }
}

// POST /api/invoices/:id/send
async function send(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
    if (invoice.status === 'void') return res.status(422).json({ message: 'Cannot send a voided invoice.' });

    const newStatus = invoice.status === 'draft' ? 'pending' : invoice.status;
    await query('UPDATE invoices SET status = ?, sent_at = NOW(), updated_at = NOW() WHERE id = ?', [newStatus, invoice.id]);

    logger.info(`Invoice ${invoice.invoice_number} sent (tenant ${req.user.tenant_id})`);
    res.json({ message: 'Invoice sent successfully.' });
  } catch (err) { next(err); }
}

// POST /api/invoices/:id/void
async function voidInvoice(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });
    if (['paid', 'void'].includes(invoice.status)) return res.status(422).json({ message: 'This invoice cannot be voided.' });
    await query('UPDATE invoices SET status = ?, updated_at = NOW() WHERE id = ?', ['void', invoice.id]);
    res.json({ message: 'Invoice voided.' });
  } catch (err) { next(err); }
}

// POST /api/invoices/:id/duplicate
async function duplicate(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

    const items = await query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [invoice.id]);
    const tenant = req.user;

    const newId = await transaction(async (conn) => {
      const invNum    = await getNextInvoiceNumber(tenant.tenant_id, tenant.invoice_prefix || 'INV-');
      const invNumInt = parseInt(invNum.replace(/\D/g, '')) || 1;
      const today2    = new Date().toISOString().slice(0, 10);
      const due       = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

      const [r] = await conn.execute(
        `INSERT INTO invoices (tenant_id, client_id, invoice_number, invoice_number_int, status, currency, tax_rate, subtotal, tax_amount, total_amount, amount_paid, amount_due, issue_date, due_date, notes, terms, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [invoice.tenant_id, invoice.client_id, invNum, invNumInt, invoice.currency, invoice.tax_rate, invoice.subtotal, invoice.tax_amount, invoice.total_amount, invoice.total_amount, today2, due, invoice.notes, invoice.terms]
      );
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        await conn.execute(
          'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())',
          [r.insertId, item.description, item.quantity, item.unit_price, item.amount, i]
        );
      }
      return r.insertId;
    });

    const newInvoice = await queryOne('SELECT i.*, c.name as client_name FROM invoices i LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = ?', [newId]);
    const newItems   = await query('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order', [newId]);
    res.status(201).json({ data: { ...formatInvoice(newInvoice), items: newItems } });
  } catch (err) { next(err); }
}

// POST /api/invoices/:id/payments/manual
async function recordManualPayment(req, res, next) {
  try {
    const invoice = await queryOne('SELECT * FROM invoices WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [req.params.id, req.user.tenant_id]);
    if (!invoice) return res.status(404).json({ message: 'Invoice not found.' });

    const { amount, notes, paid_at } = req.body;
    if (parseFloat(amount) > parseFloat(invoice.amount_due)) {
      return res.status(422).json({ message: 'Amount exceeds outstanding balance.' });
    }

    await transaction(async (conn) => {
      await conn.execute(
        'INSERT INTO payments (tenant_id, invoice_id, client_id, amount, currency, gateway, status, paid_at, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, "manual", "success", ?, ?, NOW(), NOW())',
        [invoice.tenant_id, invoice.id, invoice.client_id, amount, invoice.currency, paid_at || new Date(), notes || null]
      );
      const newPaid = parseFloat(invoice.amount_paid) + parseFloat(amount);
      const newDue  = Math.max(0, parseFloat(invoice.total_amount) - newPaid);
      const status  = newDue <= 0 ? 'paid' : invoice.status;
      await conn.execute(
        'UPDATE invoices SET amount_paid = ?, amount_due = ?, status = ?, paid_at = ?, updated_at = NOW() WHERE id = ?',
        [newPaid.toFixed(2), newDue.toFixed(2), status, newDue <= 0 ? new Date() : invoice.paid_at, invoice.id]
      );
    });

    res.json({ message: 'Payment recorded successfully.' });
  } catch (err) { next(err); }
}

function formatInvoice(inv) {
  if (!inv) return null;
  return {
    id:             inv.id,
    invoice_number: inv.invoice_number,
    status:         inv.status,
    currency:       inv.currency,
    subtotal:       parseFloat(inv.subtotal),
    tax_rate:       parseFloat(inv.tax_rate),
    tax_amount:     parseFloat(inv.tax_amount),
    total_amount:   parseFloat(inv.total_amount),
    amount_paid:    parseFloat(inv.amount_paid),
    amount_due:     parseFloat(inv.amount_due),
    issue_date:     inv.issue_date?.toString().slice(0, 10),
    due_date:       inv.due_date?.toString().slice(0, 10),
    paid_at:        inv.paid_at,
    sent_at:        inv.sent_at,
    notes:          inv.notes,
    terms:          inv.terms,
    pdf_url:        inv.pdf_url,
    created_at:     inv.created_at,
    client: inv.client_name ? {
      id:       inv.client_id,
      name:     inv.client_name,
      email:    inv.client_email,
      address:  inv.client_address,
      currency: inv.client_currency,
    } : undefined,
  };
}

module.exports = { index, show, store, update, destroy, send, voidInvoice, duplicate, recordManualPayment, exportCsv };

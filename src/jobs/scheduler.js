const cron   = require('node-cron');
const { query, queryOne } = require('../config/database');
const logger = require('../config/logger');
const axios  = require('axios');

// ─── Process recurring invoices (runs daily at 6 AM) ─────────────────────────
async function processRecurringInvoices() {
  logger.info('Running: processRecurringInvoices');
  try {
    const schedules = await query(
      `SELECT r.*, t.invoice_prefix, t.tax_rate as tenant_tax_rate, t.status as tenant_status,
              t.trial_ends_at, c.email as client_email, c.name as client_name
       FROM recurring_schedules r
       JOIN tenants t ON t.id = r.tenant_id
       JOIN clients c ON c.id = r.client_id
       WHERE r.is_active = 1
         AND r.next_run_at <= NOW()
         AND (r.ends_at IS NULL OR r.ends_at > NOW())
         AND r.deleted_at IS NULL`
    );

    for (const schedule of schedules) {
      try {
        // Skip if tenant is not active
        if (!['active','trial'].includes(schedule.tenant_status)) continue;

        const today   = new Date().toISOString().slice(0,10);
        const dueDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0,10);

        // Get next invoice number
        const row    = await queryOne('SELECT MAX(invoice_number_int) as last FROM invoices WHERE tenant_id = ?', [schedule.tenant_id]);
        const prefix = schedule.invoice_prefix || 'INV-';
        const last   = row?.last || 0;
        const invNum = `${prefix}${String(last + 1).padStart(4, '0')}`;
        const taxRate = schedule.tax_rate || schedule.tenant_tax_rate || 0;
        const amount  = parseFloat(schedule.amount);
        const taxAmt  = parseFloat((amount * taxRate / 100).toFixed(2));
        const total   = amount + taxAmt;

        const { pool } = require('../config/database');
        const [invRes] = await pool.execute(
          `INSERT INTO invoices (tenant_id, client_id, recurring_schedule_id, invoice_number, invoice_number_int, status, currency, tax_rate, subtotal, tax_amount, total_amount, amount_paid, amount_due, issue_date, due_date, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NOW(), NOW())`,
          [schedule.tenant_id, schedule.client_id, schedule.id, invNum, last+1, schedule.currency, taxRate, amount.toFixed(2), taxAmt.toFixed(2), total.toFixed(2), total.toFixed(2), today, dueDate, schedule.description]
        );

        await pool.execute(
          'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 0, NOW(), NOW())',
          [invRes.insertId, schedule.description, amount.toFixed(2), amount.toFixed(2)]
        );

        // Advance next run date
        const next = getNextDate(schedule.frequency, schedule.next_run_at);
        await query(
          'UPDATE recurring_schedules SET next_run_at = ?, last_sent_at = NOW(), sent_count = sent_count + 1, updated_at = NOW() WHERE id = ?',
          [next, schedule.id]
        );

        logger.info(`Recurring invoice ${invNum} created for schedule ${schedule.id}`);
      } catch (err) {
        logger.error(`Recurring invoice failed for schedule ${schedule.id}: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error('processRecurringInvoices error:', err.message);
  }
}

// ─── Send payment reminders (runs daily at 8 AM) ──────────────────────────────
async function sendPaymentReminders() {
  logger.info('Running: sendPaymentReminders');
  try {
    const overdueInvoices = await query(
      `SELECT i.*, c.email as client_email, c.name as client_name, t.name as tenant_name
       FROM invoices i
       JOIN clients c ON c.id = i.client_id
       JOIN tenants t ON t.id = i.tenant_id
       WHERE i.status IN ('pending','overdue')
         AND i.due_date < CURDATE()
         AND (i.reminder_sent_at IS NULL OR i.reminder_sent_at < DATE_SUB(NOW(), INTERVAL 7 DAY))
         AND i.deleted_at IS NULL`
    );

    for (const invoice of overdueInvoices) {
      // Update overdue status
      if (invoice.status === 'pending') {
        await query("UPDATE invoices SET status = 'overdue', updated_at = NOW() WHERE id = ?", [invoice.id]);
      }
      // Mark reminder sent
      await query('UPDATE invoices SET reminder_sent_at = NOW() WHERE id = ?', [invoice.id]);
      logger.info(`Payment reminder logged for invoice ${invoice.invoice_number} to ${invoice.client_email}`);
      // In production: send email via nodemailer here
    }
  } catch (err) {
    logger.error('sendPaymentReminders error:', err.message);
  }
}

// ─── Fetch exchange rates (runs every 6 hours) ────────────────────────────────
async function fetchExchangeRates() {
  const apiKey = process.env.EXCHANGE_RATE_API_KEY;
  const apiUrl = process.env.EXCHANGE_RATE_API_URL;
  if (!apiKey || !apiUrl) return;

  const bases = ['USD','NGN','GBP','EUR','GHS','KES','ZAR'];
  logger.info('Running: fetchExchangeRates');

  for (const base of bases) {
    try {
      const { data } = await axios.get(`${apiUrl}/${apiKey}/latest/${base}`, { timeout: 10000 });
      const rates = data.conversion_rates || {};

      for (const [target, rate] of Object.entries(rates)) {
        if (bases.includes(target) && target !== base) {
          await query(
            'INSERT INTO exchange_rates (base_currency, target_currency, rate, fetched_at, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW(), NOW())',
            [base, target, rate]
          );
        }
      }
    } catch (err) {
      logger.error(`Exchange rate fetch failed for ${base}: ${err.message}`);
    }
  }
}

// ─── Get next date for a recurring schedule ───────────────────────────────────
function getNextDate(frequency, fromDate) {
  const d = new Date(fromDate);
  switch (frequency) {
    case 'weekly':    d.setDate(d.getDate() + 7);       break;
    case 'monthly':   d.setMonth(d.getMonth() + 1);     break;
    case 'quarterly': d.setMonth(d.getMonth() + 3);     break;
    case 'annually':  d.setFullYear(d.getFullYear() + 1); break;
  }
  return d.toISOString().slice(0, 10);
}

// ─── Start all scheduled jobs ─────────────────────────────────────────────────
function startScheduler() {
  // Every day at 6:00 AM
  cron.schedule('0 6 * * *', processRecurringInvoices, { timezone: 'UTC' });

  // Every day at 8:00 AM
  cron.schedule('0 8 * * *', sendPaymentReminders, { timezone: 'UTC' });

  // Every 6 hours
  cron.schedule('0 */6 * * *', fetchExchangeRates, { timezone: 'UTC' });

  logger.info('Scheduled jobs: recurring invoices (6 AM), reminders (8 AM), FX rates (every 6h)');
}

module.exports = { startScheduler, processRecurringInvoices, sendPaymentReminders };

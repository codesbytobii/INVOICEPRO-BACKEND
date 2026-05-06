require('dotenv').config();
const { pool }        = require('../../src/config/database');
const { hashPassword } = require('../../src/utils/helpers');

async function seed() {
  const conn = await pool.getConnection();
  console.log('🌱 Seeding database...\n');

  try {
    // ── System admin ──────────────────────────────────────────────────────────
    const adminEmail = 'admin@invoicepro.io';
    const [existAdmin] = await conn.execute('SELECT id FROM users WHERE email = ?', [adminEmail]);

    if (existAdmin.length === 0) {
      const hashedPw = await hashPassword('Admin@invoicepro2026!');
      await conn.execute(
        `INSERT INTO users (first_name, last_name, email, password, role, is_active, is_system_admin, email_verified_at, created_at, updated_at)
         VALUES ('Super', 'Admin', ?, ?, 'admin', 1, 1, NOW(), NOW(), NOW())`,
        [adminEmail, hashedPw]
      );
      console.log('  ✓ System admin created');
      console.log('    Email:    admin@invoicepro.io');
      console.log('    Password: Admin@invoicepro2026!\n');
    } else {
      console.log('  ⏭  System admin already exists\n');
    }

    // ── Demo tenant ───────────────────────────────────────────────────────────
    const demoEmail = 'demo@invoicepro.io';
    const [existTenant] = await conn.execute('SELECT id FROM tenants WHERE email = ?', [demoEmail]);

    let tenantId;

    if (existTenant.length === 0) {
      const trialEnds = new Date(Date.now() + 14 * 86400000);
      const [tRes] = await conn.execute(
        `INSERT INTO tenants (name, slug, email, plan, status, trial_ends_at, default_currency, invoice_prefix, tax_rate, tax_label, payment_terms, invoice_footer, created_at, updated_at)
         VALUES ('Demo Business Ltd', 'demo-business-ltd', ?, 'growth', 'active', ?, 'USD', 'INV-', 7.5, 'VAT', 'Net 30', 'Thank you for your business!', NOW(), NOW())`,
        [demoEmail, trialEnds]
      );
      tenantId = tRes.insertId;
      console.log('  ✓ Demo tenant created');
    } else {
      tenantId = existTenant[0].id;
      console.log('  ⏭  Demo tenant already exists');
    }

    // ── Demo user ─────────────────────────────────────────────────────────────
    const userEmail = 'ade@demo.invoicepro.io';
    const [existUser] = await conn.execute('SELECT id FROM users WHERE email = ?', [userEmail]);

    if (existUser.length === 0) {
      const hashedPw = await hashPassword('Demo@2026!');
      await conn.execute(
        `INSERT INTO users (tenant_id, first_name, last_name, email, password, role, is_active, email_verified_at, created_at, updated_at)
         VALUES (?, 'Ade', 'Okonkwo', ?, ?, 'owner', 1, NOW(), NOW(), NOW())`,
        [tenantId, userEmail, hashedPw]
      );
      console.log('  ✓ Demo user created');
      console.log('    Email:    ade@demo.invoicepro.io');
      console.log('    Password: Demo@2026!\n');
    } else {
      console.log('  ⏭  Demo user already exists\n');
    }

    // ── Demo clients ──────────────────────────────────────────────────────────
    const [existClients] = await conn.execute('SELECT COUNT(*) as c FROM clients WHERE tenant_id = ?', [tenantId]);
    if (existClients[0].c === 0) {
      const clients = [
        ['Acme Corp',     'billing@acme.com',    '+234 801 234 5678', '12 Commerce St, Lagos',    'USD'],
        ['TechNova Ltd',  'finance@technova.io', '+234 802 345 6789', '5 Tech Hub, Abuja',         'GBP'],
        ['BuildRight Inc','accounts@buildright.ng','+234 803 456 7890','8 Industrial Ave, Kano',   'USD'],
        ['GreenLeaf Co',  'pay@greenleaf.co',    '+234 804 567 8901', '3 Garden Rd, Port Harcourt','NGN'],
        ['Zenith Media',  'invoices@zenith.media','+234 805 678 9012','22 Media Lane, Lagos',      'USD'],
      ];
      for (const [name, email, phone, address, currency] of clients) {
        await conn.execute(
          'INSERT INTO clients (tenant_id, name, email, phone, address, currency, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, NOW(), NOW())',
          [tenantId, name, email, phone, address, currency]
        );
      }
      console.log('  ✓ Demo clients created (5)');
    } else {
      console.log('  ⏭  Demo clients already exist');
    }

    // ── Demo invoices ─────────────────────────────────────────────────────────
    const [existInvoices] = await conn.execute('SELECT COUNT(*) as c FROM invoices WHERE tenant_id = ?', [tenantId]);
    if (existInvoices[0].c === 0) {
      const [clientRows] = await conn.execute('SELECT id FROM clients WHERE tenant_id = ? ORDER BY id', [tenantId]);
      const cids = clientRows.map(r => r.id);

      const invoices = [
        [cids[0], 'INV-0001', 1, 'paid',    'USD', 8200,  0,    7.5, '2026-04-10', '2026-05-10'],
        [cids[1], 'INV-0002', 2, 'paid',    'GBP', 3750,  0,    7.5, '2026-04-05', '2026-04-20'],
        [cids[2], 'INV-0003', 3, 'paid',    'USD', 12000, 0,    7.5, '2026-03-28', '2026-04-28'],
        [cids[3], 'INV-0004', 4, 'pending', 'NGN', 890,   0,    7.5, '2026-04-08', '2026-04-29'],
        [cids[4], 'INV-0005', 5, 'pending', 'USD', 4500,  0,    7.5, '2026-04-12', '2026-05-12'],
        [cids[0], 'INV-0006', 6, 'overdue', 'USD', 5600,  0,    7.5, '2026-03-20', '2026-04-20'],
      ];

      for (const [clientId, num, numInt, status, currency, subtotal, paid, taxRate, issued, due] of invoices) {
        const taxAmt = parseFloat((subtotal * taxRate / 100).toFixed(2));
        const total  = subtotal + taxAmt;
        const amtPaid  = status === 'paid' ? total : 0;
        const amtDue   = status === 'paid' ? 0 : total;
        const paidAt   = status === 'paid' ? '2026-04-15 10:00:00' : null;
        const sentAt   = status !== 'draft' ? '2026-04-01 10:00:00' : null;

        const [invRes] = await conn.execute(
          `INSERT INTO invoices (tenant_id, client_id, invoice_number, invoice_number_int, status, currency, tax_rate, subtotal, tax_amount, total_amount, amount_paid, amount_due, issue_date, due_date, paid_at, sent_at, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Demo invoice', NOW(), NOW())`,
          [tenantId, clientId, num, numInt, status, currency, taxRate, subtotal.toFixed(2), taxAmt.toFixed(2), total.toFixed(2), amtPaid.toFixed(2), amtDue.toFixed(2), issued, due, paidAt, sentAt]
        );
        await conn.execute(
          'INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, amount, sort_order, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 0, NOW(), NOW())',
          [invRes.insertId, 'Professional services', subtotal.toFixed(2), subtotal.toFixed(2)]
        );
      }
      console.log('  ✓ Demo invoices created (6)\n');
    } else {
      console.log('  ⏭  Demo invoices already exist\n');
    }

    console.log('✅ Seeding complete!\n');
    console.log('─────────────────────────────────────────');
    console.log('  System admin:  admin@invoicepro.io');
    console.log('  Password:      Admin@invoicepro2026!');
    console.log('');
    console.log('  Demo business: ade@demo.invoicepro.io');
    console.log('  Password:      Demo@2026!');
    console.log('─────────────────────────────────────────\n');

  } catch (err) {
    console.error('❌ Seeding failed:', err.message);
    process.exit(1);
  } finally {
    conn.release();
    await pool.end();
  }
}

seed();

require('dotenv').config();
const { pool } = require('../src/config/database');

const args  = process.argv.slice(2);
const fresh = args.includes('--fresh');

const migrations = [
  {
    name: 'create_tenants_table',
    sql: `CREATE TABLE IF NOT EXISTS tenants (
      id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name              VARCHAR(200)  NOT NULL,
      slug              VARCHAR(220)  NOT NULL UNIQUE,
      email             VARCHAR(254)  NOT NULL UNIQUE,
      phone             VARCHAR(30)   DEFAULT NULL,
      address           TEXT          DEFAULT NULL,
      logo_url          VARCHAR(500)  DEFAULT NULL,
      plan              ENUM('starter','growth','enterprise') NOT NULL DEFAULT 'starter',
      status            ENUM('active','trial','suspended','cancelled') NOT NULL DEFAULT 'trial',
      trial_ends_at     DATETIME      DEFAULT NULL,
      plan_expires_at   DATETIME      DEFAULT NULL,
      default_currency  CHAR(3)       NOT NULL DEFAULT 'USD',
      invoice_prefix    VARCHAR(20)   NOT NULL DEFAULT 'INV-',
      tax_rate          DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
      tax_label         VARCHAR(20)   NOT NULL DEFAULT 'Tax',
      tax_number        VARCHAR(50)   DEFAULT NULL,
      payment_terms     VARCHAR(50)   NOT NULL DEFAULT 'Net 30',
      invoice_footer    TEXT          DEFAULT NULL,
      settings          JSON          DEFAULT NULL,
      created_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at        DATETIME      DEFAULT NULL,
      INDEX idx_status  (status),
      INDEX idx_plan    (plan)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_users_table',
    sql: `CREATE TABLE IF NOT EXISTS users (
      id                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      tenant_id             INT UNSIGNED DEFAULT NULL,
      first_name            VARCHAR(100) NOT NULL,
      last_name             VARCHAR(100) NOT NULL,
      email                 VARCHAR(254) NOT NULL UNIQUE,
      password              VARCHAR(255) NOT NULL,
      role                  ENUM('owner','admin','member') NOT NULL DEFAULT 'owner',
      is_active             TINYINT(1)   NOT NULL DEFAULT 1,
      is_system_admin       TINYINT(1)   NOT NULL DEFAULT 0,
      email_verified_at     DATETIME     DEFAULT NULL,
      last_login_at         DATETIME     DEFAULT NULL,
      created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at            DATETIME     DEFAULT NULL,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
      INDEX idx_tenant_email (tenant_id, email),
      INDEX idx_email_active (email, is_active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_personal_access_tokens_table',
    sql: `CREATE TABLE IF NOT EXISTS personal_access_tokens (
      id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      tokenable_type  VARCHAR(255) NOT NULL,
      tokenable_id    INT UNSIGNED NOT NULL,
      name            VARCHAR(255) NOT NULL,
      token           VARCHAR(255) NOT NULL UNIQUE,
      abilities       TEXT         DEFAULT NULL,
      last_used_at    DATETIME     DEFAULT NULL,
      expires_at      DATETIME     DEFAULT NULL,
      created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_tokenable (tokenable_type, tokenable_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_clients_table',
    sql: `CREATE TABLE IF NOT EXISTS clients (
      id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      tenant_id    INT UNSIGNED NOT NULL,
      name         VARCHAR(200) NOT NULL,
      email        VARCHAR(254) NOT NULL,
      phone        VARCHAR(30)  DEFAULT NULL,
      address      TEXT         DEFAULT NULL,
      city         VARCHAR(100) DEFAULT NULL,
      state        VARCHAR(100) DEFAULT NULL,
      country      VARCHAR(100) DEFAULT NULL,
      postal_code  VARCHAR(20)  DEFAULT NULL,
      currency     CHAR(3)      NOT NULL DEFAULT 'USD',
      tax_number   VARCHAR(50)  DEFAULT NULL,
      notes        TEXT         DEFAULT NULL,
      is_active    TINYINT(1)   NOT NULL DEFAULT 1,
      created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at   DATETIME     DEFAULT NULL,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
      INDEX idx_tenant_active (tenant_id, is_active),
      INDEX idx_tenant_email  (tenant_id, email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_recurring_schedules_table',
    sql: `CREATE TABLE IF NOT EXISTS recurring_schedules (
      id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      tenant_id    INT UNSIGNED NOT NULL,
      client_id    INT UNSIGNED NOT NULL,
      description  VARCHAR(300) NOT NULL,
      amount       DECIMAL(12,2) NOT NULL,
      currency     CHAR(3)       NOT NULL DEFAULT 'USD',
      tax_rate     DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
      frequency    ENUM('weekly','monthly','quarterly','annually') NOT NULL DEFAULT 'monthly',
      next_run_at  DATETIME     NOT NULL,
      ends_at      DATETIME     DEFAULT NULL,
      is_active    TINYINT(1)   NOT NULL DEFAULT 1,
      sent_count   INT UNSIGNED NOT NULL DEFAULT 0,
      last_sent_at DATETIME     DEFAULT NULL,
      template_items JSON       DEFAULT NULL,
      created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at   DATETIME     DEFAULT NULL,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
      FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE RESTRICT,
      INDEX idx_tenant_active   (tenant_id, is_active),
      INDEX idx_active_next_run (is_active, next_run_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_invoices_table',
    sql: `CREATE TABLE IF NOT EXISTS invoices (
      id                    INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      tenant_id             INT UNSIGNED  NOT NULL,
      client_id             INT UNSIGNED  NOT NULL,
      recurring_schedule_id INT UNSIGNED  DEFAULT NULL,
      invoice_number        VARCHAR(50)   NOT NULL UNIQUE,
      invoice_number_int    INT UNSIGNED  NOT NULL DEFAULT 0,
      status                ENUM('draft','pending','paid','overdue','void') NOT NULL DEFAULT 'draft',
      currency              CHAR(3)       NOT NULL DEFAULT 'USD',
      exchange_rate         DECIMAL(12,6) NOT NULL DEFAULT 1.000000,
      subtotal              DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      tax_rate              DECIMAL(5,2)  NOT NULL DEFAULT 0.00,
      tax_amount            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      total_amount          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      amount_paid           DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      amount_due            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      issue_date            DATE          NOT NULL,
      due_date              DATE          NOT NULL,
      paid_at               DATETIME      DEFAULT NULL,
      sent_at               DATETIME      DEFAULT NULL,
      viewed_at             DATETIME      DEFAULT NULL,
      reminder_sent_at      DATETIME      DEFAULT NULL,
      notes                 TEXT          DEFAULT NULL,
      terms                 TEXT          DEFAULT NULL,
      pdf_url               VARCHAR(500)  DEFAULT NULL,
      created_at            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at            DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      deleted_at            DATETIME      DEFAULT NULL,
      FOREIGN KEY (tenant_id)             REFERENCES tenants(id)             ON DELETE CASCADE,
      FOREIGN KEY (client_id)             REFERENCES clients(id)             ON DELETE RESTRICT,
      FOREIGN KEY (recurring_schedule_id) REFERENCES recurring_schedules(id) ON DELETE SET NULL,
      INDEX idx_tenant_status   (tenant_id, status),
      INDEX idx_tenant_due      (tenant_id, due_date),
      INDEX idx_tenant_client   (tenant_id, client_id),
      INDEX idx_tenant_created  (tenant_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_invoice_items_table',
    sql: `CREATE TABLE IF NOT EXISTS invoice_items (
      id          INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
      invoice_id  INT UNSIGNED  NOT NULL,
      description VARCHAR(500)  NOT NULL,
      quantity    DECIMAL(10,2) NOT NULL DEFAULT 1.00,
      unit_price  DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      amount      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      sort_order  TINYINT UNSIGNED NOT NULL DEFAULT 0,
      created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      INDEX idx_invoice_sort (invoice_id, sort_order)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_payments_table',
    sql: `CREATE TABLE IF NOT EXISTS payments (
      id                 INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
      tenant_id          INT UNSIGNED  NOT NULL,
      invoice_id         INT UNSIGNED  NOT NULL,
      client_id          INT UNSIGNED  NOT NULL,
      amount             DECIMAL(12,2) NOT NULL,
      currency           CHAR(3)       NOT NULL,
      gateway            VARCHAR(50)   NOT NULL DEFAULT 'manual',
      gateway_reference  VARCHAR(255)  UNIQUE DEFAULT NULL,
      gateway_response   JSON          DEFAULT NULL,
      status             ENUM('success','failed','pending') NOT NULL DEFAULT 'success',
      paid_at            DATETIME      DEFAULT NULL,
      notes              TEXT          DEFAULT NULL,
      created_at         DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at         DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (tenant_id)  REFERENCES tenants(id)  ON DELETE CASCADE,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (client_id)  REFERENCES clients(id)  ON DELETE RESTRICT,
      INDEX idx_tenant_invoice (tenant_id, invoice_id),
      INDEX idx_gateway_ref    (gateway_reference),
      INDEX idx_tenant_paid    (tenant_id, paid_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_exchange_rates_table',
    sql: `CREATE TABLE IF NOT EXISTS exchange_rates (
      id              INT UNSIGNED  AUTO_INCREMENT PRIMARY KEY,
      base_currency   CHAR(3)       NOT NULL,
      target_currency CHAR(3)       NOT NULL,
      rate            DECIMAL(16,6) NOT NULL,
      fetched_at      DATETIME      NOT NULL,
      created_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_currencies (base_currency, target_currency, fetched_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
  {
    name: 'create_activity_log_table',
    sql: `CREATE TABLE IF NOT EXISTS activity_log (
      id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      log_name    VARCHAR(255) DEFAULT NULL,
      description TEXT         NOT NULL,
      subject_type VARCHAR(255) DEFAULT NULL,
      subject_id  BIGINT UNSIGNED DEFAULT NULL,
      causer_type VARCHAR(255) DEFAULT NULL,
      causer_id   BIGINT UNSIGNED DEFAULT NULL,
      properties  JSON         DEFAULT NULL,
      created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_log_name  (log_name),
      INDEX idx_subject   (subject_type, subject_id),
      INDEX idx_causer    (causer_type, causer_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  },
];

const dropOrder = [
  'activity_log','exchange_rates','payments',
  'invoice_items','invoices','recurring_schedules',
  'clients','personal_access_tokens','users','tenants',
];

async function migrate() {
  const conn = await pool.getConnection();
  try {
    console.log('🚀 Starting migrations...\n');

    if (fresh) {
      console.log('⚠️  Fresh mode — dropping all tables...');
      await conn.execute('SET FOREIGN_KEY_CHECKS = 0');
      for (const table of dropOrder) {
        await conn.execute(`DROP TABLE IF EXISTS ${table}`);
        console.log(`  Dropped: ${table}`);
      }
      await conn.execute('SET FOREIGN_KEY_CHECKS = 1');
      console.log('');
    }

    // Migrations tracking table
    await conn.execute(`CREATE TABLE IF NOT EXISTS _migrations (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      name       VARCHAR(255) NOT NULL UNIQUE,
      run_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    for (const m of migrations) {
      const [existing] = await conn.execute('SELECT id FROM _migrations WHERE name = ?', [m.name]);
      if (existing.length > 0 && !fresh) {
        console.log(`  ⏭  Skipping: ${m.name}`);
        continue;
      }
      await conn.execute(m.sql);
      if (!fresh) await conn.execute('INSERT IGNORE INTO _migrations (name) VALUES (?)', [m.name]);
      console.log(`  ✓  ${m.name}`);
    }

    console.log('\n✅ Migrations complete!\n');
  } catch (err) {
    console.error('\n❌ Migration failed:', err.message);
    process.exit(1);
  } finally {
    conn.release();
    await pool.end();
  }
}

migrate();

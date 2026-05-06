# InvoicePro API — Node.js Backend

Built with Node.js, Express, and MySQL. Works on Windows with XAMPP. No PHP needed.

## Quick start

### 1. Install Node.js
Download from https://nodejs.org (LTS version)

### 2. Start XAMPP MySQL
Open XAMPP Control Panel → Start MySQL

### 3. Create the database
Go to http://localhost/phpmyadmin → SQL tab → Run:
```sql
CREATE DATABASE IF NOT EXISTS invoicepro CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

### 4. Install and configure
```bash
cd invoicepro-node
npm install
copy .env.example .env
```
Open .env — default settings work for XAMPP root with no password.

### 5. Run migrations and seed
```bash
npm run migrate
npm run seed
```

### 6. Start the server
```bash
npm run dev
```

Server runs at http://localhost:8000

Test: http://localhost:8000/api/health

---

## Seeded credentials

| Role         | Email                    | Password              |
|--------------|--------------------------|-----------------------|
| System Admin | admin@invoicepro.io      | Admin@invoicepro2026! |
| Demo User    | ade@demo.invoicepro.io   | Demo@2026!            |

---

## Connect to frontend

In invoicepro-frontend, create .env.local:
```
NEXT_PUBLIC_API_URL=http://localhost:8000/api
```

---

## Commands

```bash
npm run dev          # Start with auto-reload
npm start            # Start production
npm run migrate      # Create all tables
npm run migrate -- --fresh   # Drop and recreate all tables
npm run seed         # Add demo data
npm run setup        # Migrate + seed together
```

---

## API routes

All protected routes require: `Authorization: Bearer {token}`

| Method | Route | Description |
|--------|-------|-------------|
| POST | /api/auth/register | Register |
| POST | /api/auth/login | Login |
| POST | /api/auth/logout | Logout |
| GET  | /api/auth/me | Current user |
| GET  | /api/invoices | List invoices |
| POST | /api/invoices | Create invoice |
| GET  | /api/invoices/:id | Get invoice |
| PUT  | /api/invoices/:id | Update invoice |
| DELETE | /api/invoices/:id | Delete invoice |
| POST | /api/invoices/:id/send | Send invoice |
| POST | /api/invoices/:id/void | Void invoice |
| POST | /api/invoices/:id/duplicate | Duplicate |
| GET  | /api/invoices/export | Export CSV |
| POST | /api/invoices/:id/payments/manual | Record payment |
| GET  | /api/clients | List clients |
| POST | /api/clients | Create client |
| PUT  | /api/clients/:id | Update client |
| DELETE | /api/clients/:id | Delete client |
| GET  | /api/recurring | Recurring schedules |
| POST | /api/recurring | Create schedule |
| POST | /api/recurring/:id/toggle | Pause/resume |
| GET  | /api/reports/dashboard | Dashboard stats |
| GET  | /api/reports/revenue | Revenue report |
| GET  | /api/reports/aging | Invoice aging |
| GET  | /api/reports/currency | Currency breakdown |
| POST | /api/admin/login | Admin login |
| GET  | /api/admin/tenants | All businesses |
| GET  | /api/admin/tenants/stats | Platform stats |
| POST | /api/admin/tenants/:id/suspend | Suspend |
| POST | /api/admin/tenants/:id/reactivate | Reactivate |

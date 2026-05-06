const express   = require('express');
const rateLimit = require('express-rate-limit');
const { body }  = require('express-validator');

const authCtrl    = require('../controllers/authController');
const invoiceCtrl = require('../controllers/invoiceController');
const {
  clientIndex, clientShow, clientStore, clientUpdate, clientDestroy,
  recurringIndex, recurringStore, recurringToggle, recurringDestroy,
  reportDashboard, reportRevenue, reportAging, reportCurrency,
  adminStats, adminTenants, adminShowTenant, adminSuspend, adminReactivate,
} = require('../controllers/otherControllers');

const { authenticate, requireActiveTenant, authenticateAdmin } = require('../middleware');

const router = express.Router();

// ─── Rate limiters ────────────────────────────────────────────────────────────
const authLimiter = rateLimit({
  windowMs: 60 * 1000, max: 10,
  message: { message: 'Too many attempts. Please wait a minute.' },
  standardHeaders: true, legacyHeaders: false,
});

const adminLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, max: 10,
  message: { message: 'Too many admin login attempts.' },
  standardHeaders: true, legacyHeaders: false,
});

// ─── Validators ───────────────────────────────────────────────────────────────
const registerRules = [
  body('first_name').notEmpty().withMessage('First name is required.'),
  body('last_name').notEmpty().withMessage('Last name is required.'),
  body('business_name').notEmpty().withMessage('Business name is required.'),
  body('email').isEmail().withMessage('A valid email is required.'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters.'),
  body('plan').optional().isIn(['starter','growth','enterprise']),
  body('currency').optional().isIn(['USD','NGN','GBP','EUR','GHS','KES','ZAR']),
];

const loginRules = [
  body('email').isEmail().withMessage('A valid email is required.'),
  body('password').notEmpty().withMessage('Password is required.'),
];

const invoiceRules = [
  body('client_id').isInt({ min: 1 }).withMessage('A valid client is required.'),
  body('currency').isIn(['USD','NGN','GBP','EUR','GHS','KES','ZAR']).withMessage('Invalid currency.'),
  body('issue_date').isDate().withMessage('A valid issue date is required.'),
  body('due_date').isDate().withMessage('A valid due date is required.'),
  body('items').isArray({ min: 1 }).withMessage('At least one line item is required.'),
  body('items.*.description').notEmpty().withMessage('Item description is required.'),
  body('items.*.quantity').isFloat({ min: 0.01 }).withMessage('Quantity must be greater than 0.'),
  body('items.*.unit_price').isFloat({ min: 0 }).withMessage('Unit price must be 0 or greater.'),
];

const clientRules = [
  body('name').notEmpty().withMessage('Client name is required.'),
  body('email').isEmail().withMessage('A valid email is required.'),
  body('currency').isIn(['USD','NGN','GBP','EUR','GHS','KES','ZAR']).withMessage('Invalid currency.'),
];

const recurringRules = [
  body('client_id').isInt({ min: 1 }).withMessage('A valid client is required.'),
  body('description').notEmpty().withMessage('Description is required.'),
  body('amount').isFloat({ min: 0.01 }).withMessage('Amount must be greater than 0.'),
  body('frequency').isIn(['weekly','monthly','quarterly','annually']).withMessage('Invalid frequency.'),
  body('next_run_at').isDate().withMessage('A valid start date is required.'),
];

// ─── Health check (public) ────────────────────────────────────────────────────
router.get('/health', async (req, res) => {
  try {
    const { queryOne } = require('../config/database');
    await queryOne('SELECT 1');
    return res.json({ status: 'ok', timestamp: new Date().toISOString(), db: 'connected' });
  } catch {
    return res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

// ─── Public auth routes ───────────────────────────────────────────────────────
router.post('/auth/register',        authLimiter,  registerRules, authCtrl.register);
router.post('/auth/login',           authLimiter,  loginRules,    authCtrl.login);
router.post('/auth/forgot-password',               authCtrl.forgotPassword);

// ─── Authenticated auth routes ────────────────────────────────────────────────
router.post('/auth/logout', authenticate, authCtrl.logout);
router.get('/auth/me',      authenticate, authCtrl.me);

// ─── Protected app routes ─────────────────────────────────────────────────────
const app = express.Router();
app.use(authenticate);
app.use(requireActiveTenant);

// Invoices
app.get('/invoices/export',               invoiceCtrl.exportCsv);
app.get('/invoices',                      invoiceCtrl.index);
app.post('/invoices',                     invoiceRules, invoiceCtrl.store);
app.get('/invoices/:id',                  invoiceCtrl.show);
app.put('/invoices/:id',                  invoiceCtrl.update);
app.delete('/invoices/:id',               invoiceCtrl.destroy);
app.post('/invoices/:id/send',            invoiceCtrl.send);
app.post('/invoices/:id/void',            invoiceCtrl.voidInvoice);
app.post('/invoices/:id/duplicate',       invoiceCtrl.duplicate);
app.post('/invoices/:id/payments/manual', invoiceCtrl.recordManualPayment);

// Clients
app.get('/clients',      clientIndex);
app.post('/clients',     clientRules, clientStore);
app.get('/clients/:id',  clientShow);
app.put('/clients/:id',  clientUpdate);
app.delete('/clients/:id', clientDestroy);

// Recurring
app.get('/recurring',             recurringIndex);
app.post('/recurring',            recurringRules, recurringStore);
app.post('/recurring/:id/toggle', recurringToggle);
app.delete('/recurring/:id',      recurringDestroy);

// Reports
app.get('/reports/dashboard', reportDashboard);
app.get('/reports/revenue',   reportRevenue);
app.get('/reports/aging',     reportAging);
app.get('/reports/currency',  reportCurrency);

router.use(app);

// ─── Admin routes ─────────────────────────────────────────────────────────────
// Public: admin login
router.post('/admin/login', adminLimiter, loginRules, authCtrl.adminLogin);

// Protected: all other admin routes
const adminRouter = express.Router();
adminRouter.use(authenticateAdmin);
adminRouter.post('/logout',                 authCtrl.logout);
adminRouter.get('/tenants/stats',           adminStats);
adminRouter.get('/tenants',                 adminTenants);
adminRouter.get('/tenants/:id',             adminShowTenant);
adminRouter.post('/tenants/:id/suspend',    adminSuspend);
adminRouter.post('/tenants/:id/reactivate', adminReactivate);

router.use('/admin', adminRouter);

module.exports = router;

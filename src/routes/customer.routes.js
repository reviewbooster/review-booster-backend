'use strict';

const nodePath  = require('path');
const multer    = require('multer');
const express   = require('express');
const router    = express.Router();
const auth      = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const requirePermission = require('../middleware/requirePermission');
const asyncWrap = require('../utils/asyncWrap');
const { validate, validateQuery } = require('../middleware/validate');
const { createCustomerSchema, updateCustomerSchema, listCustomersSchema } = require('../validation/customer.validation');
const {
  listCustomers,
  createCustomer,
  getCustomer,
  updateCustomer,
  deleteCustomer,
  importCustomers,
  getCustomerRequests,
  getCustomerReviews,
  exportCustomers,
  getCustomerTags,
} = require('../controllers/customer.controller');
const {
  getNextFollowUp,
  setFollowUp,
  completeFollowUp,
  cancelFollowUp,
} = require('../controllers/followup.controller');

const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 512 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = nodePath.extname(file.originalname).toLowerCase();
    if (ext === '.csv' || ext === '.xlsx') { cb(null, true); }
    else { cb(new Error('Only .csv and .xlsx files are supported.')); }
  },
});

router.use(auth);

router.get('/',  roleGuard('owner', 'branch_manager', 'staff'), validateQuery(listCustomersSchema), asyncWrap(listCustomers));

router.post('/', roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), validate(createCustomerSchema), asyncWrap(createCustomer));

router.post('/import',
  roleGuard('owner', 'branch_manager', 'staff'),
  requirePermission('manage_customers'),
  (req, res, next) => upload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  }),
  asyncWrap(importCustomers)
);

router.get('/export',        roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(exportCustomers));
router.get('/tags',          roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getCustomerTags));
router.get('/:id',           roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getCustomer));
router.get('/:id/requests',  roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getCustomerRequests));
router.get('/:id/reviews',   roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getCustomerReviews));
router.get('/:id/follow-up',           roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getNextFollowUp));
router.put('/:id/follow-up',           roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), asyncWrap(setFollowUp));
router.post('/:id/follow-up/complete', roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), asyncWrap(completeFollowUp));
router.delete('/:id/follow-up',        roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), asyncWrap(cancelFollowUp));
router.put('/:id',    roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), validate(updateCustomerSchema), asyncWrap(updateCustomer));
router.delete('/:id', roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_customers'), asyncWrap(deleteCustomer));

module.exports = router;

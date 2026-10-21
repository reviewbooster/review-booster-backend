'use strict';
const express   = require('express');
const auth      = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const requirePermission = require('../middleware/requirePermission');
const asyncWrap = require('../utils/asyncWrap');
const { getSettings, updateSettings, getDueCustomers, markSent } = require('../controllers/winback.controller');

const router = express.Router();

router.get('/settings',            auth, roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getSettings));
router.patch('/settings',          auth, roleGuard('owner'), asyncWrap(updateSettings));
router.get('/due',                 auth, roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_winback'), asyncWrap(getDueCustomers));
router.post('/mark-sent/:customerId', auth, roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_winback'), asyncWrap(markSent));

module.exports = router;

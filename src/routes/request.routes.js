'use strict';

const express   = require('express');
const router    = express.Router();
const auth      = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const requirePermission = require('../middleware/requirePermission');
const asyncWrap = require('../utils/asyncWrap');
const { validate, validateQuery } = require('../middleware/validate');
const { sendRequestSchema, listRequestsSchema } = require('../validation/request.validation');
const { sendRequest, listRequests } = require('../controllers/request.controller');

router.use(auth);

router.post('/', roleGuard('owner', 'branch_manager', 'staff'), requirePermission('send_requests'), validate(sendRequestSchema), asyncWrap(sendRequest));
router.get('/',  roleGuard('owner', 'branch_manager', 'staff'), validateQuery(listRequestsSchema), asyncWrap(listRequests));

module.exports = router;

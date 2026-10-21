'use strict';
const express   = require('express');
const multer    = require('multer');
const router    = express.Router();
const auth      = require('../middleware/auth');
const roleGuard = require('../middleware/roleGuard');
const asyncWrap = require('../utils/asyncWrap');
const {
  listBusinesses, deleteBusiness, resetBusinessPassword,
  getResetRequests, getMyQrToken, getMySettings, updateMySettings, markFeatureSeen, getMyResults, setGoogleNumbers, uploadMyLogo, deleteMyLogo,
  updateGoogleUrl, toggleSuspend, getBusinessQr, listStaff, createStaff, deleteStaff, patchStaffLocations, patchStaffPermissions, resetStaffPassword,
} = require('../controllers/business.controller');
const { getMyStory, saveMyStory, withdrawMyStory } = require('../controllers/successStory.controller');
const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 10 * 1024 * 1024 }, // 10MB -- phone camera photos are often 3-8MB; Cloudinary resizes to 400x400 regardless
});
const requireSuperAdmin = (req, res, next) => {
  if (req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Access denied. Super admin only.' });
  }
  next();
};
// Owner + staff can view; only the owner can change settings, logo, or team
router.get('/my-qr',          auth,                              asyncWrap(getMyQrToken));
router.get('/my-settings',    auth,                              asyncWrap(getMySettings));
router.patch('/my-settings',  auth, roleGuard('owner'),           asyncWrap(updateMySettings));
router.patch('/my-settings/feature-seen', auth,                   asyncWrap(markFeatureSeen)); // owner OR staff
router.get('/my-results',   auth,                              asyncWrap(getMyResults)); // owner + staff
router.put('/my-google-numbers', auth, roleGuard('owner'),   asyncWrap(setGoogleNumbers));
router.get('/my-success-story',    auth, roleGuard('owner'), asyncWrap(getMyStory));
router.put('/my-success-story',    auth, roleGuard('owner'), asyncWrap(saveMyStory));
router.delete('/my-success-story', auth, roleGuard('owner'), asyncWrap(withdrawMyStory));
router.post('/my-logo',       auth, roleGuard('owner'), upload.single('logo'), asyncWrap(uploadMyLogo));
router.delete('/my-logo',     auth, roleGuard('owner'), asyncWrap(deleteMyLogo));

// Staff management -- owner can manage branch_manager and staff accounts;
// a branch_manager can only manage staff accounts within their own
// assigned location(s) -- enforced in the controller, not here.
router.get('/staff',          auth, roleGuard('owner', 'branch_manager'), asyncWrap(listStaff));
router.post('/staff',         auth, roleGuard('owner', 'branch_manager'), asyncWrap(createStaff));
router.delete('/staff/:id',   auth, roleGuard('owner', 'branch_manager'), asyncWrap(deleteStaff));
// Phase 3 (Locations and Team, spec section 8): assign a branch manager or
// staff account to one or more locations. Full-replace semantics; see
// business.controller.js's patchStaffLocations for details.
router.patch('/staff/:id/locations', auth, roleGuard('owner', 'branch_manager'), asyncWrap(patchStaffLocations));
// Sets a staff account's granted permissions (never applies to a
// branch_manager -- they have full implicit access to their own location).
router.patch('/staff/:id/permissions', auth, roleGuard('owner', 'branch_manager'), asyncWrap(patchStaffPermissions));
// Regenerates a branch manager's or staff member's password (real one is
// never recoverable) and returns the new plaintext once, for the Team
// page's WhatsApp resend.
router.post('/staff/:id/reset-password', auth, roleGuard('owner', 'branch_manager'), asyncWrap(resetStaffPassword));

// Super-admin routes
router.get('/',                auth, requireSuperAdmin, asyncWrap(listBusinesses));
router.get('/reset-requests',  auth, requireSuperAdmin, asyncWrap(getResetRequests));
router.get('/:id/qr',          auth, requireSuperAdmin, asyncWrap(getBusinessQr));
router.patch('/:id/google-url', auth, requireSuperAdmin, asyncWrap(updateGoogleUrl));
router.patch('/:id/suspend',    auth, requireSuperAdmin, asyncWrap(toggleSuspend));
router.delete('/:id',           auth, requireSuperAdmin, asyncWrap(deleteBusiness));
router.post('/:id/reset-password', auth, requireSuperAdmin, asyncWrap(resetBusinessPassword));
module.exports = router;

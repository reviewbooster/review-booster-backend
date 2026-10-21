'use strict';
/**
 * business.controller.js
 * Super-admin: list, delete businesses, reset passwords.
 * getMyQrToken: authenticated owner endpoint, no super_admin check.
 * getBusinessQr: super_admin can fetch/generate any business QR token.
 *
 * Phase 1 (Owner Dashboard & Multi-Location spec): listStaff/createStaff/
 * deleteStaff now read and write role: 'branch_manager' instead of the old
 * 'staff' value (User.role enum was renamed -- see models/User.js and
 * migrate-to-locations.js, which relabels every existing account). The
 * route paths (/api/business/staff...) and the plan-limit key 'staff' used
 * for seat-count gating below are deliberately left unchanged -- that key
 * names a billing concept (how many team-member seats a plan allows), not
 * a role, and renaming it would be a separate, unrelated change.
 *
 * Phase 3 (Locations and Team, spec section 8): createStaff now accepts
 * an optional location_ids array so a new branch manager can be scoped to
 * one or more locations at creation time, listStaff returns location_ids/
 * active_location_id so the owner's Team page can show current
 * assignments, and a new patchStaffLocations lets the owner change those
 * assignments later. All three are still scoped to req.user.business_id
 * and verify every location_id actually belongs to that business, so an
 * owner can never assign (or accidentally reveal) another business's
 * locations.
 *
 * createStaff now requires a phone, stored on the User doc (see
 * models/User.js) so the owner's Team page can build a one-tap WhatsApp
 * message to the new branch manager with their login link, email, and
 * temporary password right after creation.
 *
 * resetStaffPassword: for an EXISTING branch manager, the real password
 * is never recoverable (only a bcrypt hash is stored), so the Team page's
 * per-row WhatsApp resend button calls this to generate a brand-new
 * random password, store its hash, force a change on next login, and
 * return the plaintext exactly once so it can be sent on WhatsApp. It is
 * never logged or stored anywhere in plaintext.
 */
const nodeCrypto    = require('crypto');
const mongoose      = require('mongoose');
const Business      = require('../models/Business');
const User          = require('../models/User');
const Location      = require('../models/Location');
const Customer      = require('../models/Customer');
const ReviewRequest = require('../models/ReviewRequest');
const Review        = require('../models/Review');
const Alert         = require('../models/Alert');
const { logAction } = require('./auditLog.controller');
const { getPlanLimits, canUseFeature, getEffectivePlanSlug } = require('../utils/planLimits');
const { lockedResponse } = require('../utils/planGate');
const { buildResults } = require('../utils/resultsSnapshot');

// Generates a random 10-character password for resetStaffPassword below.
// Excludes visually-confusable characters (0/O, 1/l/I) since this gets
// read off a phone screen and retyped on first login.
function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = nodeCrypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

// GET /api/business
const listBusinesses = async (req, res) => {
  const businesses = await Business.find({}).sort({ createdAt: -1 }).lean();
  res.json({ data: businesses });
};

// DELETE /api/business/:id
const deleteBusiness = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid business ID.' });
  }
  const business = await Business.findById(id);
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  await Promise.all([
    User.deleteMany({ business_id: id }),
    Customer.deleteMany({ business_id: id }),
    ReviewRequest.deleteMany({ business_id: id }),
    Review.deleteMany({ business_id: id }),
    Alert.deleteMany({ business_id: id }),
  ]);
  await Business.findByIdAndDelete(id);
  await logAction(req, {
    action: 'business.delete',
    target_type: 'Business',
    target_id: id,
    target_label: business.name,
  });
  res.json({ data: { message: 'Business and all related data deleted.' } });
};

// POST /api/business/:id/reset-password
const resetBusinessPassword = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid business ID.' });
  }
  const { new_password } = req.body;
  if (!new_password || new_password.length < 8) {
    return res.status(400).json({ error: 'new_password must be at least 8 characters.' });
  }
  const user = await User.findOne({ business_id: id, role: 'owner' });
  if (!user) {
    return res.status(404).json({ error: 'Owner account not found for this business.' });
  }
  const bcrypt = require('bcryptjs');
  const password_hash = await bcrypt.hash(new_password, 12);
  await User.updateOne(
    { _id: user._id },
    {
      password_hash,
      must_change_password:     true,
      refresh_token_hash:       null,
      password_reset_requested: false,
    }
  );
  await logAction(req, {
    action: 'business.reset_password',
    target_type: 'Business',
    target_id: id,
    target_label: user.email,
  });
  res.json({ data: { message: 'Password reset. Owner must change it on next login.', email: user.email } });
};

// GET /api/business/reset-requests
const getResetRequests = async (req, res) => {
  const users = await User.find({ password_reset_requested: true })
    .populate('business_id', 'name type')
    .select('name email role business_id created_at')
    .lean();
  res.json({ data: users });
};

// GET /api/business/my-qr — any authenticated user with a business_id
const getMyQrToken = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const business = await Business.findById(req.user.business_id)
    .select('qr_token name type')
    .lean();
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  if (!business.qr_token) {
    const doc = await Business.findById(req.user.business_id);
    doc.qr_token = nodeCrypto.randomBytes(16).toString('hex');
    await doc.save();
    business.qr_token = doc.qr_token;
  }
  res.json({ data: { qr_token: business.qr_token, business_name: business.name, business_type: business.type || null } });
};

// GET /api/business/:id/qr — super_admin fetches any business QR token (auto-creates if missing)
const getBusinessQr = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid business ID.' });
  }
  const business = await Business.findById(id);
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  if (!business.qr_token) {
    business.qr_token = nodeCrypto.randomBytes(16).toString('hex');
    await business.save();
  }
  res.json({ data: { qr_token: business.qr_token, business_name: business.name } });
};

// PATCH /api/business/:id/google-url — super_admin only
const updateGoogleUrl = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid business ID.' });
  }
  const { google_review_url } = req.body;
  if (!google_review_url || !google_review_url.startsWith('https://')) {
    return res.status(400).json({ error: 'A valid Google review URL starting with https:// is required.' });
  }
  const business = await Business.findById(id);
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  business.google_review_url = google_review_url;
  await business.save();
  res.json({ data: { message: 'Google review URL updated.', google_review_url: business.google_review_url } });
};

// PATCH /api/business/:id/suspend -- super_admin only
const toggleSuspend = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: 'Invalid business ID.' });
  }
  const business = await Business.findById(id);
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  business.is_suspended = !business.is_suspended;
  await business.save();
  if (business.is_suspended) {
    await User.updateMany({ business_id: id }, { refresh_token_hash: null });
  }
  const action = business.is_suspended ? 'suspended' : 'enabled';
  await logAction(req, {
    action: business.is_suspended ? 'business.suspend' : 'business.enable',
    target_type: 'Business',
    target_id: id,
    target_label: business.name,
  });
  res.json({ data: { message: 'Business ' + action + '.', is_suspended: business.is_suspended } });
};

// GET /api/business/my-settings - authenticated owner endpoint, no super_admin check
const getMySettings = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const business = await Business.findById(req.user.business_id)
    .select('name type type_other google_review_url whatsapp_consent_required plan plan_expires_at trial_ends_at brand_logo_url created_at message_templates onboarding_completed product_intro_seen product_tour_completed product_tour_started tour_skipped product_features_seen')
    .lean();
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  // effective_plan = the tier actually in force right now (Growth during a
  // trial, Free once it ends or a paid plan lapses) -- what the header badge shows.
  res.json({ data: Object.assign({}, business, { effective_plan: getEffectivePlanSlug(business) }) });
};

// PATCH /api/business/my-settings - authenticated owner endpoint, no super_admin check
const updateMySettings = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const { name, type, type_other, google_review_url, whatsapp_consent_required, message_templates, onboarding_completed, product_intro_seen, product_tour_completed, product_tour_started, tour_skipped } = req.body;

  const business = await Business.findById(req.user.business_id);
  if (!business) {
    return res.status(404).json({ error: 'Business not found.' });
  }

  if (name !== undefined) {
    if (!name.trim()) {
      return res.status(400).json({ error: 'Business name cannot be empty.' });
    }
    business.name = name.trim();
  }

  if (type !== undefined) {
    const allowed = ['salon', 'barbershop', 'gym', 'dental', 'clinic', 'restaurant', 'retail', 'auto', 'real_estate', 'education', 'pet_care', 'other'];
    if (!allowed.includes(type)) {
      return res.status(400).json({ error: 'Invalid business type.' });
    }
    business.type = type;
    if (type === 'other') {
      if (type_other !== undefined) {
        if (!type_other || !type_other.trim()) {
          return res.status(400).json({ error: 'Please describe your business type.' });
        }
        business.type_other = type_other.trim().slice(0, 50);
      }
    } else {
      business.type_other = null;
    }
  }

  if (google_review_url !== undefined) {
    const trimmed = (google_review_url || '').trim();
    if (trimmed && !trimmed.startsWith('https://')) {
      return res.status(400).json({ error: 'Google review URL must start with https://.' });
    }
    business.google_review_url = trimmed || null;
  }

  if (whatsapp_consent_required !== undefined) {
    business.whatsapp_consent_required = !!whatsapp_consent_required;
  }

  if (message_templates !== undefined) {
    if (req.user.role !== 'super_admin') {
      const myEffectivePlan = getEffectivePlanSlug(business);
      if (!(await canUseFeature(myEffectivePlan, 'custom_templates'))) {
        return lockedResponse(res, business, { kind: 'feature', feature: 'custom_templates' });
      }
    }
    var mt = message_templates || {};
    if (mt.review_request !== undefined) {
      business.message_templates.review_request = (mt.review_request || '').trim() || null;
    }
    if (mt.thank_refer !== undefined) {
      business.message_templates.thank_refer = (mt.thank_refer || '').trim() || null;
    }
    if (mt.resolved_followup !== undefined) {
      business.message_templates.resolved_followup = (mt.resolved_followup || '').trim() || null;
    }
  }

  if (onboarding_completed !== undefined) {
    business.onboarding_completed = !!onboarding_completed;
  }

  if (product_intro_seen !== undefined) {
    business.product_intro_seen = !!product_intro_seen;
  }

  if (product_tour_completed !== undefined) {
    business.product_tour_completed = !!product_tour_completed;
  }

  if (product_tour_started !== undefined) {
    business.product_tour_started = !!product_tour_started;
  }

  if (tour_skipped !== undefined) {
    business.tour_skipped = !!tour_skipped;
  }

  await business.save();

  res.json({ data: {
    name: business.name,
    type: business.type,
    type_other: business.type_other,
    google_review_url: business.google_review_url,
    whatsapp_consent_required: business.whatsapp_consent_required,
    plan: business.plan,
    trial_ends_at: business.trial_ends_at,
    brand_logo_url: business.brand_logo_url,
    message_templates: business.message_templates,
    onboarding_completed: business.onboarding_completed,
    product_intro_seen: business.product_intro_seen,
    product_tour_completed: business.product_tour_completed,
    product_tour_started: business.product_tour_started,
    tour_skipped: business.tour_skipped,
  } });
};

// PATCH /api/business/my-settings/feature-seen - authenticated (owner OR staff);
// marks one product-feature key (e.g. 'dive_qr', 'info_growth') as seen for
// this business, idempotently. Deliberately its own endpoint rather than
// folded into updateMySettings above, since that one is owner-only and this
// needs to work for branch_manager logins too -- it is product-adoption
// tracking, not a business setting.
const markFeatureSeen = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const { key } = req.body;
  if (!key || typeof key !== 'string') {
    return res.status(400).json({ error: 'A feature key is required.' });
  }
  await Business.updateOne(
    { _id: req.user.business_id },
    { $addToSet: { product_features_seen: key } }
  );
  res.json({ data: { key } });
};

// POST /api/business/my-logo - authenticated owner endpoint, uploads to Cloudinary
const uploadMyLogo = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Image file is required.' });
  }
  const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (!allowed.includes(req.file.mimetype)) {
    return res.status(400).json({ error: 'Only JPEG, PNG, and WebP images are allowed.' });
  }

  const cloudinary = require('../config/cloudinary');
  const dataUri = 'data:' + req.file.mimetype + ';base64,' + req.file.buffer.toString('base64');

  const uploadResult = await cloudinary.uploader.upload(dataUri, {
    folder: 'reviewbooster/business-logos',
    public_id: String(req.user.business_id),
    overwrite: true,
    transformation: [{ width: 400, height: 400, crop: 'fill', gravity: 'face' }],
  });

  const business = await Business.findByIdAndUpdate(
    req.user.business_id,
    { brand_logo_url: uploadResult.secure_url },
    { new: true }
  ).select('brand_logo_url');

  res.json({ data: { brand_logo_url: business.brand_logo_url } });
};

// DELETE /api/business/my-logo - owner only
const deleteMyLogo = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const cloudinary = require('../config/cloudinary');
  try {
    await cloudinary.uploader.destroy('reviewbooster/business-logos/' + String(req.user.business_id));
  } catch (e) {
    // Non-fatal -- proceed to clear the DB reference even if the Cloudinary delete fails
  }
  const business = await Business.findByIdAndUpdate(
    req.user.business_id,
    { brand_logo_url: null },
    { new: true }
  ).select('brand_logo_url');
  res.json({ data: { brand_logo_url: business.brand_logo_url } });
};


// Fixed set of permissions grantable to a 'staff' account. owner and
// branch_manager never need this list -- they have full, implicit access
// to everything within their own scope (business-wide for owner, their
// assigned location(s) for branch_manager). Keep in sync with
// middleware/requirePermission.js callers and the Team page's checklist.
const STAFF_PERMISSION_KEYS = [
  'send_requests',
  'manage_customers',
  'reply_feedback',
  'manage_winback',
];

function sanitizePermissions(input) {
  if (!Array.isArray(input)) return [];
  return input.filter(function (p) { return STAFF_PERMISSION_KEYS.includes(p); });
}

// GET /api/business/staff -- owner sees every branch_manager AND staff
// account in the business. A branch_manager sees only the staff accounts
// assigned to their own location(s) -- never other branch managers, and
// never staff belonging to a location they don't manage.
const listStaff = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const filter = { business_id: req.user.business_id };
  if (req.user.role === 'branch_manager') {
    filter.role = 'staff';
    filter.location_ids = { $in: req.user.location_ids || [] };
  } else {
    filter.role = { $in: ['branch_manager', 'staff'] };
  }
  const staff = await User.find(filter)
    .select('name email phone role permissions created_at location_ids active_location_id')
    .sort({ created_at: -1 });
  res.json({ data: staff });
};

// POST /api/business/staff -- owner can create a branch_manager or a staff
// account for their own business. A branch_manager may only create staff
// (never another branch_manager), and only assigned to location(s) they
// themselves manage.
const createStaff = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const { name, email, password, location_ids, phone, permissions } = req.body;
  let role = req.body.role === 'staff' ? 'staff' : 'branch_manager';
  if (req.user.role === 'branch_manager') {
    role = 'staff'; // a branch manager can never create another branch manager
  }

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Name is required.' });
  }
  if (!email || !email.trim()) {
    return res.status(400).json({ error: 'Email is required.' });
  }
  if (!password || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (!phone || !phone.trim()) {
    return res.status(400).json({ error: 'Phone number is required.' });
  }

  const myBusiness = await Business.findById(req.user.business_id).select('plan trial_ends_at plan_expires_at').lean();
  const limits = await getPlanLimits(getEffectivePlanSlug(myBusiness));
  if (role === 'staff') {
    const currentStaffMemberCount = await User.countDocuments({ business_id: req.user.business_id, role: 'staff' });
    if (currentStaffMemberCount >= limits.staff_members) {
      return lockedResponse(res, myBusiness, { kind: 'cap', feature: 'staff_members', limit: limits.staff_members });
    }
  } else {
    const currentManagerCount = await User.countDocuments({ business_id: req.user.business_id, role: 'branch_manager' });
    if (currentManagerCount >= limits.staff) {
      return lockedResponse(res, myBusiness, { kind: 'cap', feature: 'staff', limit: limits.staff });
    }
  }

  const existing = await User.findOne({ email: email.toLowerCase().trim() });
  if (existing) {
    return res.status(409).json({ error: 'A user with that email already exists.' });
  }

  // Phase 3: optional location assignment at creation time. Every id must
  // actually belong to this business -- silently drops anything that
  // doesn't. A branch_manager is further restricted to their own assigned
  // location(s) -- they can never place a staff member outside their scope.
  let requestedIds = Array.isArray(location_ids) ? location_ids : [];
  if (req.user.role === 'branch_manager') {
    const ownIds = (req.user.location_ids || []).map(String);
    requestedIds = requestedIds.length > 0
      ? requestedIds.filter(function (id) { return ownIds.includes(String(id)); })
      : ownIds;
  }
  let assignedLocationIds = [];
  if (requestedIds.length > 0) {
    const validLocations = await Location.find({
      _id: { $in: requestedIds },
      business_id: req.user.business_id,
    }).select('_id').lean();
    assignedLocationIds = validLocations.map(function (l) { return l._id; });
  }

  const bcrypt = require('bcryptjs');
  const password_hash = await bcrypt.hash(password, 12);

  const staff = await User.create({
    business_id:           req.user.business_id,
    name:                  name.trim(),
    email:                 email.toLowerCase().trim(),
    phone:                 phone.trim(),
    password_hash,
    role,
    must_change_password:  true,
    location_ids:          assignedLocationIds,
    active_location_id:    assignedLocationIds.length > 0 ? assignedLocationIds[0] : null,
    permissions:           role === 'staff' ? sanitizePermissions(permissions) : [],
  });

  res.status(201).json({
    data: {
      _id: staff._id,
      name: staff.name,
      email: staff.email,
      phone: staff.phone,
      role: staff.role,
      permissions: staff.permissions,
      created_at: staff.created_at,
      location_ids: staff.location_ids,
      active_location_id: staff.active_location_id,
    },
  });
};

// DELETE /api/business/staff/:id -- owner can remove a branch_manager or
// staff account. A branch_manager may only remove a staff account within
// their own assigned location(s).
const deleteStaff = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const filter = { _id: req.params.id, business_id: req.user.business_id };
  if (req.user.role === 'branch_manager') {
    filter.role = 'staff';
    filter.location_ids = { $in: req.user.location_ids || [] };
  } else {
    filter.role = { $in: ['branch_manager', 'staff'] };
  }
  const staff = await User.findOne(filter);
  if (!staff) {
    return res.status(404).json({ error: 'Staff account not found.' });
  }
  await User.findByIdAndDelete(staff._id);
  res.json({ data: { message: 'Staff account removed.' } });
};

// PATCH /api/business/staff/:id/locations -- owner for either a branch
// manager or staff target; a branch_manager only for a staff target within
// their own assigned location(s) (same rule as createStaff above).
// Replaces the account's full location_ids list with whatever is sent --
// the frontend sends the complete desired set (a multi-select), not a diff.
//
// Also accepts an optional phone, so the owner/branch_manager can add or
// fix a number after creation (e.g. accounts created before the WhatsApp
// invite feature existed) and then use the WhatsApp resend button on the
// Team page. Omitted entirely -> phone is left untouched; sent as an
// empty string -> cleared back to null.
const patchStaffLocations = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const { location_ids, phone } = req.body;
  if (!Array.isArray(location_ids)) {
    return res.status(400).json({ error: 'location_ids must be an array.' });
  }

  const filter = { _id: req.params.id, business_id: req.user.business_id };
  if (req.user.role === 'branch_manager') {
    filter.role = 'staff';
    filter.location_ids = { $in: req.user.location_ids || [] };
  } else {
    filter.role = { $in: ['branch_manager', 'staff'] };
  }
  const staff = await User.findOne(filter);
  if (!staff) {
    return res.status(404).json({ error: 'Staff account not found.' });
  }

  let requestedIds = location_ids;
  if (req.user.role === 'branch_manager') {
    const ownIds = (req.user.location_ids || []).map(String);
    requestedIds = requestedIds.filter(function (id) { return ownIds.includes(String(id)); });
  }

  // Every id must genuinely belong to this business -- never trust the
  // request body's ids directly onto another tenant's data.
  const validLocations = requestedIds.length > 0
    ? await Location.find({ _id: { $in: requestedIds }, business_id: req.user.business_id }).select('_id').lean()
    : [];
  const validIds = validLocations.map(function (l) { return l._id; });

  staff.location_ids = validIds;
  // If the account's current active_location_id was just unassigned, fall
  // back to the first remaining location (or null) so they're never left
  // pointing at a location they can no longer access.
  const stillHasActive = staff.active_location_id &&
    validIds.some(function (id) { return String(id) === String(staff.active_location_id); });
  if (!stillHasActive) {
    staff.active_location_id = validIds.length > 0 ? validIds[0] : null;
  }

  if (phone !== undefined) {
    staff.phone = phone && phone.trim() ? phone.trim() : null;
  }

  await staff.save();

  res.json({ data: { _id: staff._id, phone: staff.phone, location_ids: staff.location_ids, active_location_id: staff.active_location_id } });
};

// PATCH /api/business/staff/:id/permissions -- owner can set permissions
// for any staff account; a branch_manager only for a staff account within
// their own assigned location(s). Only ever applies to role: 'staff' --
// branch_manager accounts have no permissions list (they have full,
// implicit access to their own location already).
const patchStaffPermissions = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const { permissions } = req.body;
  if (!Array.isArray(permissions)) {
    return res.status(400).json({ error: 'permissions must be an array.' });
  }

  const filter = { _id: req.params.id, business_id: req.user.business_id, role: 'staff' };
  if (req.user.role === 'branch_manager') {
    filter.location_ids = { $in: req.user.location_ids || [] };
  }
  const staff = await User.findOne(filter);
  if (!staff) {
    return res.status(404).json({ error: 'Staff account not found.' });
  }

  staff.permissions = sanitizePermissions(permissions);
  await staff.save();

  res.json({ data: { _id: staff._id, permissions: staff.permissions } });
};

// POST /api/business/staff/:id/reset-password -- owner for a branch
// manager or staff account; a branch_manager only for a staff account
// within their own assigned location(s). The real password is never
// recoverable (only a hash is stored), so the Team page's per-row WhatsApp
// resend button calls this to generate a brand-new random password, save
// its hash, force a change on next login, and invalidate their current
// session (refresh token cleared) since the old password no longer works.
// Returns the plaintext password exactly once, for the WhatsApp resend.
const resetStaffPassword = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const filter = { _id: req.params.id, business_id: req.user.business_id };
  if (req.user.role === 'branch_manager') {
    filter.role = 'staff';
    filter.location_ids = { $in: req.user.location_ids || [] };
  } else {
    filter.role = { $in: ['branch_manager', 'staff'] };
  }
  const staff = await User.findOne(filter);
  if (!staff) {
    return res.status(404).json({ error: 'Staff account not found.' });
  }

  const newPassword = generateTempPassword();
  const bcrypt = require('bcryptjs');
  staff.password_hash = await bcrypt.hash(newPassword, 12);
  staff.must_change_password = true;
  staff.refresh_token_hash = null;
  await staff.save();

  res.json({ data: { _id: staff._id, password: newPassword } });
};

// GET /api/business/my-results -- owner or staff. The owner's own Google
// numbers (typed in -- ReviewBooster can't read Google) plus activity counted
// live from real records since the business joined. Nothing is estimated.
const getMyResults = async (req, res) => {
  if (!req.user.business_id) {
    return res.status(403).json({ error: 'No business associated with this account.' });
  }
  const data = await buildResults(req.user.business_id);
  if (!data) {
    return res.status(404).json({ error: 'Business not found.' });
  }
  res.json({ data: data });
};
// PUT /api/business/my-google-numbers -- owner only. kind 'baseline' sets or
// corrects the starting numbers; kind 'update' adds a newer reading.
const setGoogleNumbers = async (req, res) => {
  const { kind, review_count, rating } = req.body || {};
  const n = Number(review_count);
  if (!Number.isInteger(n) || n < 0 || n > 10000000) {
    return res.status(400).json({ error: 'Review count must be a whole number.' });
  }
  let stars = null;
  if (n > 0) {
    stars = Number(rating);
    if (!(stars >= 1 && stars <= 5)) {
      return res.status(400).json({ error: 'Rating must be between 1 and 5.' });
    }
    stars = Math.round(stars * 10) / 10;
  }
  const entry = { review_count: n, rating: stars, entered_at: new Date() };

  if (kind === 'baseline') {
    await Business.updateOne({ _id: req.user.business_id }, { $set: { 'google_numbers.baseline': entry } });
  } else if (kind === 'update') {
    const existing = await Business.findById(req.user.business_id).select('google_numbers.baseline').lean();
    const hasBaseline = existing && existing.google_numbers && existing.google_numbers.baseline &&
      existing.google_numbers.baseline.review_count != null;
    if (!hasBaseline) {
      return res.status(400).json({ error: 'Enter your starting numbers first.' });
    }
    await Business.updateOne(
      { _id: req.user.business_id },
      { $push: { 'google_numbers.updates': { $each: [entry], $slice: -24 } } }
    );
  } else {
    return res.status(400).json({ error: 'Unknown request.' });
  }
  res.json({ data: entry });
};

module.exports = { getMyResults, setGoogleNumbers, listBusinesses, deleteBusiness, resetBusinessPassword, getResetRequests, getMyQrToken, getMySettings, updateMySettings, markFeatureSeen, uploadMyLogo, deleteMyLogo, updateGoogleUrl, toggleSuspend, getBusinessQr, listStaff, createStaff, deleteStaff, patchStaffLocations, patchStaffPermissions, resetStaffPassword };

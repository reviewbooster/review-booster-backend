$path = "src\controllers\business.controller.js"
$c = Get-Content -LiteralPath $path -Raw -Encoding utf8

$startMarker = "const listStaff = async (req, res) => {"
$endMarker   = "// GET /api/business/my-results"

if (-not $c.Contains($startMarker)) { Write-Host "NO MATCH (start)"; exit }
if (-not $c.Contains($endMarker))   { Write-Host "NO MATCH (end)"; exit }

$newBlock = @'
// Fixed set of permissions grantable to a 'staff' account. owner and
// branch_manager never need this list -- they have full, implicit access
// to everything within their own scope (business-wide for owner, their
// assigned location(s) for branch_manager). Keep in sync with
// middleware/requirePermission.js callers and the Team page's checklist.
const STAFF_PERMISSION_KEYS = [
  'send_requests',
  'manage_customers',
  'reply_feedback',
  'view_analytics',
  'manage_referrals',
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

// GET /api/business/my-results
'@

$re = [regex]::new([regex]::Escape($startMarker) + "[\s\S]*?" + [regex]::Escape($endMarker))
$count = $re.Matches($c).Count
if ($count -ne 1) {
  Write-Host "Expected exactly 1 match, found $count. Aborting."
} else {
  $c = $re.Replace($c, { param($m) $newBlock }, 1)

  $oldExport = "module.exports = { getMyResults, setGoogleNumbers, listBusinesses, deleteBusiness, resetBusinessPassword, getResetRequests, getMyQrToken, getMySettings, updateMySettings, markFeatureSeen, uploadMyLogo, deleteMyLogo, updateGoogleUrl, toggleSuspend, getBusinessQr, listStaff, createStaff, deleteStaff, patchStaffLocations, resetStaffPassword };"
  $newExport = "module.exports = { getMyResults, setGoogleNumbers, listBusinesses, deleteBusiness, resetBusinessPassword, getResetRequests, getMyQrToken, getMySettings, updateMySettings, markFeatureSeen, uploadMyLogo, deleteMyLogo, updateGoogleUrl, toggleSuspend, getBusinessQr, listStaff, createStaff, deleteStaff, patchStaffLocations, patchStaffPermissions, resetStaffPassword };"

  if (-not $c.Contains($oldExport)) {
    Write-Host "NO MATCH (export line) -- block replaced but export NOT updated, check manually."
  } else {
    $c = $c.Replace($oldExport, $newExport)
  }

  Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
  Write-Host "Patched."
}

git --no-pager diff src\controllers\business.controller.js

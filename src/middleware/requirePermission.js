'use strict';

/**
 * requirePermission middleware factory
 * ---
 * Used ALONGSIDE roleGuard, never instead of it -- roleGuard controls which
 * roles may reach a route at all; requirePermission further restricts a
 * 'staff' user to only the specific capabilities they've been granted.
 *
 * owner and branch_manager always pass -- they have full, implicit access
 * to everything within their own scope (business-wide for owner, their own
 * location(s) for branch_manager). Only 'staff' is checked against their
 * granted permissions list (User.permissions).
 *
 * Usage:
 *   router.post('/', auth, roleGuard('owner', 'branch_manager', 'staff'),
 *     requirePermission('manage_customers'), handler);
 *
 * Must be used AFTER auth (and normally after roleGuard) so req.user is
 * populated.
 * ---
 *
 * @param {string} key - The permission key required (see the fixed
 *   checklist in the staff-role design doc).
 * @returns {Function} Express middleware
 */
const requirePermission = (key) => {
  if (!key) {
    throw new Error('[requirePermission] A permission key must be specified');
  }

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthenticated. Use auth middleware before requirePermission.' });
    }

    const { role, permissions } = req.user;

    // super_admin, owner, and branch_manager all have implicit full access
    // within their own scope -- only staff is permission-gated.
    if (role !== 'staff') {
      return next();
    }

    if (!Array.isArray(permissions) || !permissions.includes(key)) {
      return res.status(403).json({
        error: `Access denied. Missing permission: ${key}`,
      });
    }

    return next();
  };
};

module.exports = requirePermission;

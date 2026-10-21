$path = "src\routes\customer.routes.js"
$c = Get-Content -LiteralPath $path -Raw -Encoding utf8

$old1 = "const roleGuard = require('../middleware/roleGuard');"
$new1 = "const roleGuard = require('../middleware/roleGuard');`nconst requirePermission = require('../middleware/requirePermission');"

if (-not $c.Contains($old1)) {
  Write-Host "NO MATCH (require line) -- aborting."
} else {
  $startMarker = "router.use(auth);"
  $endMarker   = "module.exports = router;"

  $re = [regex]::new([regex]::Escape($startMarker) + "[\s\S]*?" + [regex]::Escape($endMarker))
  $count = $re.Matches($c).Count

  if ($count -ne 1) {
    Write-Host "Expected exactly 1 match for the route block, found $count. Aborting."
  } else {
    $c = $c.Replace($old1, $new1)

    $newBlock = @'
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
'@

    $c = $re.Replace($c, { param($m) $newBlock }, 1)
    Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
    Write-Host "Patched."
  }
}

git --no-pager diff src\routes\customer.routes.js

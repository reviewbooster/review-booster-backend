$path = "src\routes\winback.routes.js"
$c = Get-Content -LiteralPath $path -Raw -Encoding utf8

$old1 = "const roleGuard = require('../middleware/roleGuard');"
$new1 = "const roleGuard = require('../middleware/roleGuard');`nconst requirePermission = require('../middleware/requirePermission');"

$old2 = "router.get('/settings',            auth, roleGuard('owner', 'branch_manager'), asyncWrap(getSettings));"
$new2 = "router.get('/settings',            auth, roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getSettings));"

$old3 = "router.get('/due',                 auth, roleGuard('owner', 'branch_manager'), asyncWrap(getDueCustomers));"
$new3 = "router.get('/due',                 auth, roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_winback'), asyncWrap(getDueCustomers));"

$old4 = "router.post('/mark-sent/:customerId', auth, roleGuard('owner', 'branch_manager'), asyncWrap(markSent));"
$new4 = "router.post('/mark-sent/:customerId', auth, roleGuard('owner', 'branch_manager', 'staff'), requirePermission('manage_winback'), asyncWrap(markSent));"

$ok = $true
foreach ($p in @(@($old1,"1"), @($old2,"2"), @($old3,"3"), @($old4,"4"))) {
  if (-not $c.Contains($p[0])) { Write-Host "NO MATCH ($($p[1]))"; $ok = $false }
}

if ($ok) {
  $c = $c.Replace($old1,$new1).Replace($old2,$new2).Replace($old3,$new3).Replace($old4,$new4)
  Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
  Write-Host "Patched."
} else {
  Write-Host "Aborting."
}

git --no-pager diff src\routes\winback.routes.js

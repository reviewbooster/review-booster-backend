$path = "src\routes\request.routes.js"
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

router.post('/', roleGuard('owner', 'branch_manager', 'staff'), requirePermission('send_requests'), validate(sendRequestSchema), asyncWrap(sendRequest));
router.get('/',  roleGuard('owner', 'branch_manager', 'staff'), validateQuery(listRequestsSchema), asyncWrap(listRequests));

module.exports = router;
'@

    $c = $re.Replace($c, { param($m) $newBlock }, 1)
    Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
    Write-Host "Patched."
  }
}

git --no-pager diff src\routes\request.routes.js

$path = "src\routes\review.routes.js"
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

router.get('/export',        roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(exportReviews));
router.get('/tags',          roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(listFeedbackTags));
router.get('/theme-summary', roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getThemeSummary));
router.get('/private',       roleGuard('owner', 'branch_manager', 'staff'), validateQuery(listReviewsSchema), asyncWrap(listPrivateFeedback));
router.get('/private/export', roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(exportPrivateFeedback));
router.get('/',               roleGuard('owner', 'branch_manager', 'staff'), validateQuery(listReviewsSchema), asyncWrap(listReviews));

router.get('/:id/customer-context', roleGuard('owner', 'branch_manager', 'staff'), asyncWrap(getCustomerContext));
router.post('/:id/generate-reply', roleGuard('owner'), asyncWrap(generateReplyForReview));
router.patch('/:id/resolve',       roleGuard('owner', 'branch_manager', 'staff'), requirePermission('reply_feedback'), asyncWrap(resolveFeedback));
router.patch('/:id/stage',         roleGuard('owner', 'branch_manager', 'staff'), requirePermission('reply_feedback'), asyncWrap(setFeedbackStage));
router.patch('/:id/mark-sent',     roleGuard('owner', 'branch_manager', 'staff'), requirePermission('reply_feedback'), asyncWrap(markFeedbackSent));
router.patch('/:id/notes',         roleGuard('owner', 'branch_manager', 'staff'), requirePermission('reply_feedback'), asyncWrap(setFeedbackNotes));

module.exports = router;
'@

    $c = $re.Replace($c, { param($m) $newBlock }, 1)
    Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
    Write-Host "Patched."
  }
}

git --no-pager diff src\routes\review.routes.js

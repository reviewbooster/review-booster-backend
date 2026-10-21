$path = "src\controllers\business.controller.js"
$c = Get-Content -LiteralPath $path -Raw -Encoding utf8

$old = @'
const STAFF_PERMISSION_KEYS = [
  'send_requests',
  'manage_customers',
  'reply_feedback',
  'view_analytics',
  'manage_referrals',
  'manage_winback',
];
'@

$new = @'
const STAFF_PERMISSION_KEYS = [
  'send_requests',
  'manage_customers',
  'reply_feedback',
  'manage_winback',
];
'@

if (-not $c.Contains($old)) {
  Write-Host "NO MATCH -- aborting."
} else {
  $c = $c.Replace($old, $new)
  Set-Content -LiteralPath $path -Value $c -Encoding utf8 -NoNewline
  Write-Host "Patched."
}

git --no-pager diff src\controllers\business.controller.js

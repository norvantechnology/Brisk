<#
.SYNOPSIS
    Industry-Standard End-to-End (E2E) Full Payment Flow Test Suite (Admin + Customer + Trader)
.DESCRIPTION
    Tests the complete lifecycle across all 3 sides on https://api.brisk.ie:
      1. Admin Side: Verify pricing config & custom subcategory rules (Man with a Van = Fixed €5)
      2. Customer Side: Create & publish job
      3. Trader Side: Discover job (iconUrl), submit €200 quote
      4. Customer Side: Pre-accept quote summary (€5 fee, €28.15 VAT, €233.15 total, selectionStatus = ACCEPT QUOTE)
      5. Customer Side: Accept quote -> Re-enter check (selectionStatus = PAYMENT PENDING, flowType = QUOTED, fee stays €5)
      6. Trader Side: Appears in Jobs Queue (iconUrl) -> Accept into My Jobs -> Payment Summary (vatPercentage = 13.5, netPayout = €227)
      7. Admin Side: Invoice & Trader Payout reconciliation (€233.15 customer total, €227 trader payable, €5 + €1.15 BRISK fee)
#>

$ErrorActionPreference = 'Stop'
$baseUrl = 'https://api.brisk.ie'
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  BRISK FULL E2E PAYMENT FLOW SUITE (ADMIN + CUSTOMER + TRADER)" -ForegroundColor Cyan
Write-Host "  Target: $baseUrl" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan

$passed = 0
$failed = 0

function Assert-Test {
    param(
        [string]$Name,
        [scriptblock]$Condition,
        [string]$DebugInfo = ""
    )
    try {
        $result = &$Condition
        if ($result) {
            Write-Host "  [PASS] $Name" -ForegroundColor Green
            $script:passed++
        } else {
            Write-Host "  [FAIL] $Name - Assertion returned false. $DebugInfo" -ForegroundColor Red
            $script:failed++
        }
    } catch {
        Write-Host "  [FAIL] $Name - Exception: $($_.Exception.Message) $DebugInfo" -ForegroundColor Red
        $script:failed++
    }
}

$wasteCatId = 'dc08a360-3c88-4e33-a5b0-6d8b3f1c2df9'
$manVanSubId = '0b907bcb-0512-4620-bbde-ed3e134a1ead'

# =========================================================================
# SUITE 1: ADMIN PRICING & DISPOSABLE TEST ACCOUNTS SETUP
# =========================================================================
Write-Host "`n[Suite 1: Admin Pricing Check & Test Accounts Setup]" -ForegroundColor Yellow
$adminLogin = Invoke-RestMethod -Uri "$baseUrl/admin/auth/login" -Method Post -Body '{"email":"admin@brisk.ie","password":"Password1!"}' -ContentType 'application/json'
$adminHeaders = @{ Authorization = "Bearer $($adminLogin.data.tokens.accessToken)" }

$pricingCfg = Invoke-RestMethod -Uri "$baseUrl/admin/pricing" -Method Get -Headers $adminHeaders
Assert-Test -Name "Admin global VAT rates are 13.5% standard / 23% platform" -Condition {
    $pricingCfg.data.vatTax.traderStandardRate -eq 13.5 -and $pricingCfg.data.vatTax.platformFeeRate -eq 23
}

$subcatRule = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/subcategories/$manVanSubId" -Method Get -Headers $adminHeaders
Assert-Test -Name "Man with a Van custom rule is Fixed EUR 5" -Condition {
    $subcatRule.data.effectivePricing.type -eq "FIXED" -and $subcatRule.data.effectivePricing.fixedEur -eq 5
}

# Create disposable Customer
$custEmail = "e2e.cust.$ts@brisk.ie"
$custPhone = "+35387" + ($ts % 10000000).ToString("D7")
$custPass = "Brisk@123aa"
$null = Invoke-RestMethod -Uri "$baseUrl/admin/customers" -Method Post -Headers $adminHeaders -ContentType 'application/json' -Body (@{
    fullName = "E2E Customer"
    email = $custEmail
    primaryPhone = $custPhone
    status = "ACTIVE"
    emailVerified = $true
    phoneVerified = $true
} | ConvertTo-Json)
$null = Invoke-RestMethod -Uri "$baseUrl/auth/forgot-password" -Method Post -Body (@{ mobileNumber = $custPhone } | ConvertTo-Json) -ContentType 'application/json'
$null = Invoke-RestMethod -Uri "$baseUrl/auth/reset-password" -Method Post -Body (@{ mobileNumber = $custPhone; code = "123456"; newPassword = $custPass; confirmPassword = $custPass } | ConvertTo-Json) -ContentType 'application/json'
$custLogin = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $custEmail; password = $custPass } | ConvertTo-Json) -ContentType 'application/json'
$custHeaders = @{ Authorization = "Bearer $($custLogin.data.accessToken)" }

# Create disposable Verified Trader (with Waste Removal category)
$tradEmail = "e2e.trad.$ts@brisk.ie"
$tradPhone = "+35386" + ($ts % 10000000).ToString("D7")
$null = Invoke-RestMethod -Uri "$baseUrl/admin/traders" -Method Post -Headers $adminHeaders -ContentType 'application/json' -Body (@{
    fullName = "E2E Trader"
    email = $tradEmail
    mobileNumber = $tradPhone
    traderType = "COMPANY"
    businessName = "E2E Van Services"
    country = "Ireland"
    city = "Dublin"
    status = "ACTIVE"
    verificationStatus = "VERIFIED"
    categoryIds = @($wasteCatId)
} | ConvertTo-Json)
$tradLogin = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $tradEmail; password = "Password1!" } | ConvertTo-Json) -ContentType 'application/json'
$tradHeaders = @{ Authorization = "Bearer $($tradLogin.data.accessToken)" }

Assert-Test -Name "Disposable Customer & Trader authenticated" -Condition {
    (-not [string]::IsNullOrEmpty($custLogin.data.accessToken)) -and (-not [string]::IsNullOrEmpty($tradLogin.data.accessToken))
}

# =========================================================================
# SUITE 2: CUSTOMER CREATES & PUBLISHES JOB
# =========================================================================
Write-Host "`n[Suite 2: Customer Creates & Publishes Job]" -ForegroundColor Yellow
$createJob = Invoke-RestMethod -Uri "$baseUrl/jobs" -Method Post -Headers $custHeaders -ContentType 'application/json' -Body (@{
    title = "E2E Man Van Test $ts"
    description = "Testing full E2E payment flow"
    categoryId = $wasteCatId
    subcategoryId = $manVanSubId
    quoteType = "REMOTE"
    scheduledDate = (Get-Date).AddDays(2).ToString("yyyy-MM-dd")
    timeSlot = "Morning 09:00 - 12:00"
} | ConvertTo-Json)
$jobId = $createJob.data.id

$pubJob = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/publish" -Method Post -Headers $custHeaders -ContentType 'application/json' -Body (@{
    location = @{
        addressLine1 = "25 Main Street"
        city = "Dublin"
        county = "Dublin"
        eircode = "D02 X285"
        country = "Ireland"
        latitude = 53.3498
        longitude = -6.2603
    }
} | ConvertTo-Json)

Assert-Test -Name "Customer job created and published ($jobId)" -Condition { $pubJob.success -eq $true }

# =========================================================================
# SUITE 3: TRADER DISCOVER (iconUrl) & SUBMIT €200 QUOTE
# =========================================================================
Write-Host "`n[Suite 3: Trader Discovers Job (iconUrl) & Submits €200 Quote]" -ForegroundColor Yellow
$discDetail = Invoke-RestMethod -Uri "$baseUrl/traders/jobs/discover/$jobId" -Method Get -Headers $tradHeaders
Assert-Test -Name "Discover job detail returns category iconUrl" -Condition {
    -not [string]::IsNullOrEmpty($discDetail.data.iconUrl)
} -DebugInfo "iconUrl=$($discDetail.data.iconUrl)"

$quoteRes = Invoke-RestMethod -Uri "$baseUrl/traders/jobs/discover/$jobId/quotes" -Method Post -Headers $tradHeaders -ContentType 'application/json' -Body (@{
    amount = 200
    notes = "E2E Quote €200"
} | ConvertTo-Json)
$quotesList = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/quotes" -Method Get -Headers $custHeaders
$quoteId = if ($quoteRes.data.quoteId) { $quoteRes.data.quoteId } else { $quotesList.data.quotes[0].id }

Assert-Test -Name "Trader submitted €200 quote ($quoteId)" -Condition { $quoteRes.success -eq $true -and -not [string]::IsNullOrEmpty($quoteId) } -DebugInfo "resp=$($quoteRes | ConvertTo-Json -Compress)"

# =========================================================================
# SUITE 4: CUSTOMER PRE-ACCEPT QUOTE & POST-ACCEPT RE-ENTRY CHECK
# =========================================================================
Write-Host "`n[Suite 4: Customer Quote Detail (Before & After Accept)]" -ForegroundColor Yellow
$preQuote = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/quotes/$quoteId" -Method Get -Headers $custHeaders
$preFeeRow = $preQuote.data.paymentSummaryList | Where-Object { $_.label -eq "Platform Fee" } | Select-Object -First 1

Assert-Test -Name "Pre-accept selectionStatus is ACCEPT QUOTE" -Condition {
    $preQuote.data.selectionStatus -eq "ACCEPT QUOTE"
} -DebugInfo "selectionStatus=$($preQuote.data.selectionStatus)"

Assert-Test -Name "Pre-accept shows Fixed €5 Platform Fee & €233.15 Total" -Condition {
    $preFeeRow.amount -eq "€ 5.00" -and $preQuote.data.totalAmount -eq 233.15
} -DebugInfo "fee=$($preFeeRow.amount), total=$($preQuote.data.totalAmount)"

# Customer Accepts Quote
$acceptRes = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/quotes/$quoteId/accept" -Method Post -Headers $custHeaders -ContentType 'application/json' -Body '{}'
Assert-Test -Name "Customer accepted quote successfully" -Condition { $acceptRes.success -eq $true }

# Re-enter Quote Detail AFTER accept
$postQuote = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/quotes/$quoteId" -Method Get -Headers $custHeaders
$postFeeRow = $postQuote.data.paymentSummaryList | Where-Object { $_.label -eq "Platform Fee" } | Select-Object -First 1

Assert-Test -Name "Post-accept selectionStatus is PAYMENT PENDING" -Condition {
    $postQuote.data.selectionStatus -eq "PAYMENT PENDING"
} -DebugInfo "selectionStatus=$($postQuote.data.selectionStatus)"

Assert-Test -Name "Post-accept Platform Fee STAYS € 5.00 (no 10% revert!) & Total €233.15" -Condition {
    $postFeeRow.amount -eq "€ 5.00" -and $postQuote.data.totalAmount -eq 233.15
} -DebugInfo "fee=$($postFeeRow.amount), total=$($postQuote.data.totalAmount)"

# Check Customer Job Details flowType
$custJobDetail = Invoke-RestMethod -Uri "$baseUrl/jobs/$jobId/details" -Method Get -Headers $custHeaders
Assert-Test -Name "Customer Job Details flowType stays QUOTED while unpaid" -Condition {
    $custJobDetail.data.flowType -eq "QUOTED"
} -DebugInfo "flowType=$($custJobDetail.data.flowType)"

# =========================================================================
# SUITE 5: TRADER JOBS QUEUE, ACCEPT & PAYMENT SUMMARY (13.5% VAT & €227 PAYOUT)
# =========================================================================
Write-Host "`n[Suite 5: Trader Jobs Queue, My Jobs Accept & Payment Summary]" -ForegroundColor Yellow
$queue = Invoke-RestMethod -Uri "$baseUrl/traders/jobs/queue?page=1&limit=20" -Method Get -Headers $tradHeaders
$queueItem = $queue.data.items | Where-Object { $_.id -eq $jobId } | Select-Object -First 1

Assert-Test -Name "Accepted quote job appears in Trader Jobs Queue with iconUrl" -Condition {
    $null -ne $queueItem -and $queueItem.queueKind -eq "AWAITING_TRADER_ACCEPT" -and -not [string]::IsNullOrEmpty($queueItem.iconUrl)
} -DebugInfo "queueKind=$($queueItem.queueKind), iconUrl=$($queueItem.iconUrl)"

# Trader accepts into My Jobs
$tradAccept = Invoke-RestMethod -Uri "$baseUrl/traders/jobs/mine/$jobId/accept" -Method Post -Headers $tradHeaders -ContentType 'application/json' -Body '{}'
Assert-Test -Name "Trader accepted job into My Jobs" -Condition { $tradAccept.success -eq $true }

# Check Trader My Job Detail Payment Summary
$tradPaySummary = Invoke-RestMethod -Uri "$baseUrl/traders/jobs/mine/$jobId" -Method Get -Headers $tradHeaders
$vatRow = $tradPaySummary.data.paymentSummaryList | Where-Object { $_.label -like "VAT*" } | Select-Object -First 1
$feeRow = $tradPaySummary.data.paymentSummaryList | Where-Object { $_.label -like "*Platform Fee*" } | Select-Object -First 1

Assert-Test -Name "Trader Payment Summary VAT label is VAT (13.5%) (NOT 14%)" -Condition {
    $null -ne $vatRow -and $vatRow.label -eq "VAT (13.5%)" -and $vatRow.amount -eq "€ 27.00"
} -DebugInfo "vatLabel=$($vatRow.label), vatAmount=$($vatRow.amount)"

Assert-Test -Name "Trader Payment Summary has NO negative Platform Fee deduction" -Condition {
    $null -eq $feeRow
} -DebugInfo "feeRow=$($feeRow | ConvertTo-Json -Compress)"

Assert-Test -Name "Trader netPayout is €227.00 (200 + 27 VAT, NO platform fee deduction)" -Condition {
    $tradPaySummary.data.rawNetPayout -eq 227 -and $tradPaySummary.data.netPayout -eq "€ 227.00"
} -DebugInfo "rawNetPayout=$($tradPaySummary.data.rawNetPayout), netPayout=$($tradPaySummary.data.netPayout)"

# =========================================================================
# SUITE 6: ADMIN RECONCILIATION CHECK
# =========================================================================
Write-Host "`n[Suite 6: Admin Invoice & Trader Payout Reconciliation]" -ForegroundColor Yellow
$adminJob = Invoke-RestMethod -Uri "$baseUrl/admin/jobs/$jobId" -Method Get -Headers $adminHeaders
$inv = $adminJob.data.booking.invoice

Assert-Test -Name "Admin Invoice & Trader Payout match Word Doc 100% (€233.15 billed, €227 trader payout, €5 fee)" -Condition {
    $inv.platformFee -eq 5 -and $inv.tax -eq 28.15 -and $inv.totalAmount -eq 233.15 -and $adminJob.data.traderPayout.totalPayable -eq 227
} -DebugInfo "platformFee=$($inv.platformFee), tax=$($inv.tax), total=$($inv.totalAmount), payable=$($adminJob.data.traderPayout.totalPayable)"

# =========================================================================
# SUMMARY
# =========================================================================
Write-Host "`n=================================================================" -ForegroundColor Cyan
Write-Host "  FULL E2E PAYMENT FLOW SUMMARY: $passed Passed, $failed Failed" -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
Write-Host "=================================================================" -ForegroundColor Cyan

if ($failed -gt 0) {
    exit 1
}

$ErrorActionPreference = 'Stop'
$base = 'https://api.brisk.ie'
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

$aLogin = Invoke-RestMethod -Method Post -Uri "$base/admin/auth/login" -ContentType 'application/json' -Body '{"email":"admin@brisk.ie","password":"Password1!"}'
$aHdr = @{ Authorization = "Bearer $($aLogin.data.tokens.accessToken)" }

$e2eJob = (Invoke-RestMethod -Uri "$base/admin/jobs/682d08eb-ccae-411b-82e3-bd60c5be80e7" -Headers $aHdr).data
$cLogin = Invoke-RestMethod -Uri "$base/auth/login" -Method Post -Body (@{ email = $e2eJob.customer.email; password = "Brisk@123aa" } | ConvertTo-Json) -ContentType 'application/json'
$cHdr = @{ Authorization = "Bearer $($cLogin.data.accessToken)" }
$tLogin = Invoke-RestMethod -Uri "$base/auth/login" -Method Post -Body (@{ email = $e2eJob.trader.email; password = "Password1!" } | ConvertTo-Json) -ContentType 'application/json'
$tHdr = @{ Authorization = "Bearer $($tLogin.data.accessToken)" }
$traderId = $e2eJob.trader.id

$allCats = (Invoke-RestMethod -Method Get -Uri "$base/admin/categories?limit=50" -Headers $aHdr).data
$catList = if ($allCats.categories) { $allCats.categories } elseif ($allCats.items) { $allCats.items } else { $allCats }
$activeCats = $catList | Where-Object { $_.status -eq 'active' }

# Attach all active categories to disposable trader
$null = Invoke-RestMethod -Uri "$base/admin/traders/$traderId" -Method Patch -Headers $aHdr -ContentType 'application/json' -Body (@{ categoryIds = @($activeCats.id) } | ConvertTo-Json)

$passed = 0
$failed = 0
$failures = @()

function Check-Assert($name, $cond, $info = "") {
    if ($cond) {
        Write-Host "  [PASS] $name" -ForegroundColor Green
        $script:passed++
    } else {
        Write-Host "  [FAIL] $name :: $info" -ForegroundColor Red
        $script:failed++
        $script:failures += "$name ($info)"
    }
}

foreach ($cat in $activeCats) {
    Write-Host "`n=== CATEGORY: $($cat.name) ($($cat.id)) ===" -ForegroundColor Cyan
    $subResp = (Invoke-RestMethod -Method Get -Uri "$base/admin/subcategories?categoryId=$($cat.id)&limit=20" -Headers $aHdr).data
    $subs = $subResp.subcategories | Where-Object { $_.status -eq 'active' }
    if (-not $subs -or $subs.Count -eq 0) {
        $subs = $subResp.subcategories
    }
    $sub = $subs | Select-Object -First 1
    if (-not $sub) {
        Write-Host "  [SKIP] No subcategory found" -ForegroundColor Yellow
        continue
    }

    $quoteType = if ($sub.siteVisitEnabled -eq $true -and $sub.siteVisitFee -gt 0) { "ONSITE" } else { "REMOTE" }
    $svFee = if ($quoteType -eq "ONSITE") { [double]$sub.siteVisitFee } else { 0 }

    $pricingInfo = (Invoke-RestMethod -Method Get -Uri "$base/admin/pricing/subcategories/$($sub.id)" -Headers $aHdr).data.effectivePricing
    $jobVatRate = if ($null -ne $pricingInfo.vatRate) { [double]$pricingInfo.vatRate / 100 } else { 0.135 }

    $qaAnswers = @{}
    if ($sub.qaFormSchema) {
        foreach ($q in $sub.qaFormSchema) {
            if ($q.required -and $q.id) {
                if ($q.options -and $q.options.Count -gt 0) {
                    $opt = $q.options[0]
                    $qaAnswers[$q.id] = if ($opt.value) { $opt.value } else { $opt }
                } else {
                    $qaAnswers[$q.id] = "Standard"
                }
            }
        }
    }

    $jobBody = @{
        title = "CatTest $($cat.name) $ts"
        description = "Testing $($cat.name) / $($sub.name)"
        categoryId = $cat.id
        subcategoryId = $sub.id
        quoteType = $quoteType
        scheduledDate = (Get-Date).AddDays(2).ToString("yyyy-MM-dd")
        timeSlot = "Morning 09:00 - 12:00"
    }
    if ($qaAnswers.Count -gt 0) {
        $jobBody.qaFormAnswers = $qaAnswers
    }
    $job = (Invoke-RestMethod -Uri "$base/jobs" -Method Post -Headers $cHdr -ContentType 'application/json' -Body ($jobBody | ConvertTo-Json -Depth 5)).data

    $null = Invoke-RestMethod -Uri "$base/jobs/$($job.id)/publish" -Method Post -Headers $cHdr -ContentType 'application/json' -Body (@{
        location = @{ addressLine1 = "25 Main Street"; city = "Dublin"; county = "Dublin"; eircode = "D02 X285"; country = "Ireland"; latitude = 53.3498; longitude = -6.2603 }
    } | ConvertTo-Json)

    $quote = (Invoke-RestMethod -Uri "$base/traders/jobs/discover/$($job.id)/quotes" -Method Post -Headers $tHdr -ContentType 'application/json' -Body (@{
        amount = 200
        notes = "Quote for $($cat.name)"
    } | ConvertTo-Json)).data

    $preQuote = (Invoke-RestMethod -Uri "$base/jobs/$($job.id)/quotes/$($quote.id)" -Headers $cHdr).data

    # Expected math
    $traderNet = 200 + $svFee
    $expTraderVat = [Math]::Round((200 * $jobVatRate) + ($svFee * 0.135), 2)
    $expFee = if ($pricingInfo.type -eq 'FIXED' -and $null -ne $pricingInfo.fixedEur) {
        [double]$pricingInfo.fixedEur
    } elseif ($pricingInfo.type -eq 'PERCENTAGE' -and $null -ne $pricingInfo.percentage) {
        [Math]::Round($traderNet * ([double]$pricingInfo.percentage / 100), 2)
    } else {
        [Math]::Round($traderNet * 0.10, 2)
    }
    $expFeeVat = [Math]::Round($expFee * 0.23, 2)
    $expTotal = [Math]::Round($traderNet + $expTraderVat + $expFee + $expFeeVat, 2)
    $expNetPayout = [Math]::Round($traderNet + $expTraderVat, 2)

    Check-Assert "$($cat.name) ($quoteType) Pre-accept Total = $expTotal" ($preQuote.totalAmount -eq $expTotal) "got=$($preQuote.totalAmount), sv=$svFee, fee=$expFee"

    $null = Invoke-RestMethod -Uri "$base/jobs/$($job.id)/quotes/$($quote.id)/accept" -Method Post -Headers $cHdr -ContentType 'application/json' -Body '{}'
    $postQuote = (Invoke-RestMethod -Uri "$base/jobs/$($job.id)/quotes/$($quote.id)" -Headers $cHdr).data
    Check-Assert "$($cat.name) Post-accept Total = $expTotal" ($postQuote.totalAmount -eq $expTotal) "got=$($postQuote.totalAmount)"

    $inv = (Invoke-RestMethod -Uri "$base/invoices/$($postQuote.invoiceId)" -Headers $cHdr).data
    Check-Assert "$($cat.name) Checkout Invoice Total = $expTotal & serviceCharge = 200" ($inv.totalAmount -eq $expTotal -and $inv.serviceCharge -eq 200) "invTotal=$($inv.totalAmount), sc=$($inv.serviceCharge)"

    $jd = (Invoke-RestMethod -Uri "$base/jobs/$($job.id)/details" -Headers $cHdr).data
    Check-Assert "$($cat.name) Customer Job Detail Total = $expTotal" ($jd.totalAmount -eq $expTotal) "jdTotal=$($jd.totalAmount)"

    $null = Invoke-RestMethod -Uri "$base/traders/jobs/mine/$($job.id)/accept" -Method Post -Headers $tHdr -ContentType 'application/json' -Body '{}'
    $tMine = (Invoke-RestMethod -Uri "$base/traders/jobs/mine/$($job.id)" -Headers $tHdr).data
    Check-Assert "$($cat.name) Trader Net Payout = $expNetPayout" ($tMine.rawNetPayout -eq $expNetPayout) "got=$($tMine.rawNetPayout)"

    # Add €600 materials on Plumbing to verify Two-Thirds 23% VAT rule, €50 on others
    $matAmt = if ($cat.name -eq 'Plumbing') { 600 } else { 50 }
    $null = Invoke-RestMethod -Uri "$base/traders/jobs/mine/$($job.id)/materials" -Method Post -Headers $tHdr -ContentType 'application/json' -Body (@{
        name = "Test Mat"
        detail = "E2E material"
        price = $matAmt
    } | ConvertTo-Json)
    $tAfterMat = (Invoke-RestMethod -Uri "$base/traders/jobs/mine/$($job.id)" -Headers $tHdr).data
    $expVatPctAfterMat = if ($cat.name -eq 'Plumbing') { 23 } elseif ($null -ne $pricingInfo.vatRate) { [double]$pricingInfo.vatRate } else { 13.5 }
    $vatRow = $tAfterMat.paymentSummaryList | Where-Object { $_.label -like "VAT*" } | Select-Object -First 1
    Check-Assert "$($cat.name) After €${matAmt} Material VAT% = $expVatPctAfterMat%" ($vatRow.label -like "*$expVatPctAfterMat*") "vatLabel=$($vatRow.label)"

    # Expected Trader Net Payout after adding materials
    $newTraderNet = $traderNet + $matAmt
    $newVatRate = $expVatPctAfterMat / 100
    $newExpTraderVat = [Math]::Round($newTraderNet * $newVatRate, 2)
    $newExpNetPayout = [Math]::Round($newTraderNet + $newExpTraderVat, 2)
    Check-Assert "$($cat.name) After €${matAmt} Material Net Payout = $newExpNetPayout" ($tAfterMat.rawNetPayout -eq $newExpNetPayout) "got=$($tAfterMat.rawNetPayout), exp=$newExpNetPayout"

    # Admin job check
    $adminJob = (Invoke-RestMethod -Uri "$base/admin/jobs/$($job.id)" -Headers $aHdr).data
    Check-Assert "$($cat.name) Admin Invoice Total = $expTotal" ([double]$adminJob.booking.invoice.totalAmount -eq $expTotal) "adminTotal=$($adminJob.booking.invoice.totalAmount)"
}

Write-Host "`n=================================================================" -ForegroundColor Cyan
Write-Host "  ALL CATEGORIES E2E SUMMARY: $passed Passed, $failed Failed" -ForegroundColor $(if ($failed -eq 0) { 'Green' } else { 'Red' })
if ($failures.Count -gt 0) {
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
}
Write-Host "=================================================================" -ForegroundColor Cyan
if ($failed -gt 0) { exit 1 }

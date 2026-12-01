<#
.SYNOPSIS
    Live Production Payment & Pricing API Integration Test Suite
.DESCRIPTION
    Runs automated integration checks against the live https://api.brisk.ie server
    verifying Admin Authentication, Custom Category/Subcategory Pricing, and Rule Overrides.
#>

$ErrorActionPreference = 'Stop'
$baseUrl = 'https://api.brisk.ie'

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  BRISK LIVE PAYMENT & PRICING API INTEGRATION SUITE" -ForegroundColor Cyan
Write-Host "  Target: $baseUrl" -ForegroundColor Cyan
Write-Host "====================================================" -ForegroundColor Cyan

$passed = 0
$failed = 0

function Assert-Test {
    param(
        [string]$Name,
        [scriptblock]$Condition,
        [string]$Details = ""
    )
    try {
        $result = &$Condition
        if ($result) {
            Write-Host "  [PASS] $Name" -ForegroundColor Green
            $script:passed++
        } else {
            Write-Host "  [FAIL] $Name - Assertion returned false. $Details" -ForegroundColor Red
            $script:failed++
        }
    } catch {
        Write-Host "  [FAIL] $Name - Exception: $($_.Exception.Message)" -ForegroundColor Red
        $script:failed++
    }
}

# 1. Admin Authentication
Write-Host "`n[Suite 1: Admin Authentication]" -ForegroundColor Yellow
$loginBody = '{"email":"admin@brisk.ie","password":"Password1!"}'
$login = Invoke-RestMethod -Uri "$baseUrl/admin/auth/login" -Method Post -Body $loginBody -ContentType 'application/json'

Assert-Test -Name "Admin login succeeds with 200 OK and JWT token" -Condition {
    $login.success -eq $true -and -not [string]::IsNullOrEmpty($login.data.tokens.accessToken)
}

$token = $login.data.tokens.accessToken
$headers = @{ Authorization = "Bearer $token" }

# 2. Custom Pricing Overview
Write-Host "`n[Suite 2: Custom Pricing Overview & Default Rule]" -ForegroundColor Yellow
$overview = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/custom-rules" -Method Get -Headers $headers

Assert-Test -Name "Default global rule is 10% platform fee" -Condition {
    $overview.data.defaultRule.percentage -eq 10 -and $overview.data.defaultRule.type -eq "PERCENTAGE"
}

Assert-Test -Name "Priority hierarchy is [SUBCATEGORY -> CATEGORY -> GLOBAL_DEFAULT]" -Condition {
    $overview.data.priorityOrder[0] -eq "SUBCATEGORY" -and `
    $overview.data.priorityOrder[1] -eq "CATEGORY" -and `
    $overview.data.priorityOrder[2] -eq "GLOBAL_DEFAULT"
}

Assert-Test -Name "Active custom pricing rules exist in production" -Condition {
    $overview.data.subcategories.Count -gt 0
}

# 3. Category & Subcategory Pricing APIs
Write-Host "`n[Suite 3: Category & Subcategory Pricing Endpoints]" -ForegroundColor Yellow
$cats = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/categories?limit=5" -Method Get -Headers $headers
Assert-Test -Name "Categories pricing list endpoint responds with items array" -Condition {
    $cats.success -eq $true -and $cats.data.items.Count -gt 0
}

$subcats = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/subcategories?limit=5" -Method Get -Headers $headers
Assert-Test -Name "Subcategories pricing list endpoint responds with items array" -Condition {
    $subcats.success -eq $true -and $subcats.data.items.Count -gt 0
}

# 4. Specific Rule Verification (Window Cleaning 5%, Man with a Van €5, Skip Hire €10, Solar 0% VAT)
Write-Host "`n[Suite 4: Specific Subcategory Rule Verification]" -ForegroundColor Yellow
$windowCleaning = $overview.data.subcategories | Where-Object { $_.name -like "*window cleaning*" } | Select-Object -First 1
Assert-Test -Name "Window Cleaning custom pricing is active with 5% percentage" -Condition {
    $null -ne $windowCleaning -and $windowCleaning.customPricing.percentage -eq 5
}

$manWithVan = $overview.data.subcategories | Where-Object { $_.name -like "*Man with a Van*" } | Select-Object -First 1
Assert-Test -Name "Man with a Van custom pricing is active with Fixed EUR 5 / GBP 5" -Condition {
    $null -ne $manWithVan -and $manWithVan.customPricing.type -eq "FIXED" -and $manWithVan.customPricing.fixedEur -eq 5 -and $manWithVan.customPricing.fixedGbp -eq 5
}

$skipHire = $overview.data.subcategories | Where-Object { $_.name -like "*Skip Hire*" } | Select-Object -First 1
Assert-Test -Name "Skip Hire custom pricing is active with Fixed EUR 10 / GBP 10" -Condition {
    $null -ne $skipHire -and $skipHire.customPricing.type -eq "FIXED" -and $skipHire.customPricing.fixedEur -eq 10 -and $skipHire.customPricing.fixedGbp -eq 10
}

$solarPv = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/subcategories/dd2f6b95-2c7c-4779-9c08-0c117ee777c0" -Method Get -Headers $headers
Assert-Test -Name "Solar PV Panel Installation has 0% Job VAT and standard 10% platform fee" -Condition {
    $solarPv.data.effectivePricing.customVatRate -eq 0 -and $solarPv.data.effectivePricing.percentage -eq 10
}

# 5. Dynamic Category Override & Revert Lifecycle
Write-Host "`n[Suite 5: Category Override & Revert Lifecycle]" -ForegroundColor Yellow
$testCat = $cats.data.items[0]
$catId = $testCat.id

# Set custom fee 12.5%
$setBody = @{
    enabled = $true
    type = "PERCENTAGE"
    percentage = 12.5
} | ConvertTo-Json

$updateRes = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/categories/$catId" -Method Put -Body $setBody -Headers $headers -ContentType 'application/json'
Assert-Test -Name "Successfully set category custom pricing to 12.5%" -Condition {
    $updateRes.success -eq $true -and $updateRes.data.customPricing.percentage -eq 12.5
}

# Revert back to default
$deleteRes = Invoke-RestMethod -Uri "$baseUrl/admin/pricing/categories/$catId" -Method Delete -Headers $headers
Assert-Test -Name "Successfully reset category custom pricing back to default" -Condition {
    $deleteRes.success -eq $true -and $deleteRes.data.customPricing.enabled -eq $false
}

# 6. Summary
Write-Host "`n====================================================" -ForegroundColor Cyan
Write-Host "  INTEGRATION TEST SUMMARY: $passed Passed, $failed Failed" -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
Write-Host "====================================================" -ForegroundColor Cyan

if ($failed -gt 0) {
    exit 1
}

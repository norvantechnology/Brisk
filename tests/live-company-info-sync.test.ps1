<#
.SYNOPSIS
    Live Company Info & Onboarding Sync Integration Test Suite
.DESCRIPTION
    Verifies end-to-end that updating company details (vatNumber, bio, country, county)
    via PUT /traders/me/company-info updates BOTH:
      1. GET /traders/me (data.businessInfo)
      2. GET /traders/onboarding/status (data.stepData.company_info & data.profile)
#>

$ErrorActionPreference = 'Stop'
$baseUrl = 'https://api.brisk.ie'
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  BRISK LIVE COMPANY INFO & ONBOARDING SYNC SUITE" -ForegroundColor Cyan
Write-Host "  Target: $baseUrl" -ForegroundColor Cyan
Write-Host "====================================================" -ForegroundColor Cyan

$passed = 0
$failed = 0

function Assert-Test {
    param(
        [string]$Name,
        [scriptblock]$Condition
    )
    try {
        $result = &$Condition
        if ($result) {
            Write-Host "  [PASS] $Name" -ForegroundColor Green
            $script:passed++
        } else {
            Write-Host "  [FAIL] $Name - Assertion returned false." -ForegroundColor Red
            $script:failed++
        }
    } catch {
        Write-Host "  [FAIL] $Name - Exception: $($_.Exception.Message)" -ForegroundColor Red
        $script:failed++
    }
}

$email = "test.company.$ts@brisk.ie"
$phone = "+35385" + ($ts % 10000000).ToString("D7")
$pass = "Password1!"

# 1. Create disposable COMPANY trader & login
Write-Host "`n[Suite 1: Create & Authenticate Disposable Company Trader]" -ForegroundColor Yellow
$adminLogin = Invoke-RestMethod -Uri "$baseUrl/admin/auth/login" -Method Post -Body '{"email":"admin@brisk.ie","password":"Password1!"}' -ContentType 'application/json'
$adminHeaders = @{ Authorization = "Bearer $($adminLogin.data.tokens.accessToken)" }

$created = Invoke-RestMethod -Uri "$baseUrl/admin/traders" -Method Post -Headers $adminHeaders -ContentType 'application/json' -Body (@{
    fullName = "Company Sync Tester"
    email = $email
    mobileNumber = $phone
    traderType = "COMPANY"
    businessName = "Initial Test Co"
    country = "Ireland"
    city = "Dublin"
    status = "ACTIVE"
    verificationStatus = "PENDING"
} | ConvertTo-Json)

Assert-Test -Name "Disposable COMPANY trader created" -Condition { $created.success -eq $true }

$traderLogin = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $email; password = $pass } | ConvertTo-Json) -ContentType 'application/json'
$traderHeaders = @{ Authorization = "Bearer $($traderLogin.data.accessToken)" }

Assert-Test -Name "Company trader logged in successfully" -Condition { -not [string]::IsNullOrEmpty($traderLogin.data.accessToken) }

# 2. Initialize registration & set initial company info via PUT /traders/me/company-info (VAT = IE111)
Write-Host "`n[Suite 2: Set Initial Company Info (VAT = IE111)]" -ForegroundColor Yellow
$null = Invoke-RestMethod -Uri "$baseUrl/traders/onboarding/start" -Method Post -Headers $traderHeaders -ContentType 'application/json' -Body '{}'
$initCompany = Invoke-RestMethod -Uri "$baseUrl/traders/me/company-info" -Method Put -Headers $traderHeaders -ContentType 'application/json' -Body (@{
    companyName = "Initial Test Co"
    croNumber = "12345678"
    vatNumber = "IE111"
    directorFullName = "Director One"
    bio = "Initial bio text"
    yearsExperience = 2
    addressLine1 = "10 Main St"
    city = "Dublin"
    postcode = "D01 AA01"
    country = "Ireland"
    county = "Dublin"
} | ConvertTo-Json)

Assert-Test -Name "Initial company VAT set to IE111" -Condition {
    $initCompany.data.businessInfo.vatNumber -eq "IE111"
}

# 3. Update Company Info via Profile API (PUT /traders/me/company-info -> VAT = GB999)
Write-Host "`n[Suite 3: Update VAT & Bio via PUT /traders/me/company-info (VAT = GB999)]" -ForegroundColor Yellow
$updatedProfile = Invoke-RestMethod -Uri "$baseUrl/traders/me/company-info" -Method Put -Headers $traderHeaders -ContentType 'application/json' -Body (@{
    companyName = "Updated Trader Company"
    croNumber = "87654321"
    vatNumber = "GB999"
    directorFullName = "Updated Director"
    bio = "Updated Professional Bio"
    yearsExperience = 5
    addressLine1 = "25 Main Street, Dublin 2"
    addressLine2 = ""
    city = "Dublin"
    postcode = "D02 X285"
    country = "Ireland"
    county = "Dublin"
} | ConvertTo-Json)

Assert-Test -Name "PUT /traders/me/company-info succeeded" -Condition { $updatedProfile.success -eq $true }

# 4. Verify BOTH GET /traders/me AND GET /traders/onboarding/status
Write-Host "`n[Suite 4: Verify Sync Across GET /traders/me & GET /traders/onboarding/status]" -ForegroundColor Yellow
$me = Invoke-RestMethod -Uri "$baseUrl/traders/me" -Method Get -Headers $traderHeaders
Assert-Test -Name "GET /traders/me returns updated vatNumber GB999" -Condition {
    $me.data.businessInfo.vatNumber -eq "GB999" -and $me.data.businessInfo.bio -eq "Updated Professional Bio"
}

$onboarding = Invoke-RestMethod -Uri "$baseUrl/traders/onboarding" -Method Get -Headers $traderHeaders
Assert-Test -Name "GET /traders/onboarding profile.vatNumber is synced to GB999" -Condition {
    $onboarding.data.profile.vatNumber -eq "GB999" -and $onboarding.data.profile.bio -eq "Updated Professional Bio"
}

Assert-Test -Name "GET /traders/onboarding stepData.company_info.vatNumber is synced to GB999" -Condition {
    $onboarding.data.stepData.company_info.vatNumber -eq "GB999" -and `
    $onboarding.data.stepData.company_info.bio -eq "Updated Professional Bio" -and `
    $onboarding.data.stepData.company_info.country -eq "Ireland" -and `
    $onboarding.data.stepData.company_info.county -eq "Dublin"
}

# 5. Summary
Write-Host "`n====================================================" -ForegroundColor Cyan
Write-Host "  COMPANY INFO SYNC TEST SUMMARY: $passed Passed, $failed Failed" -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
Write-Host "====================================================" -ForegroundColor Cyan

if ($failed -gt 0) {
    exit 1
}

<#
.SYNOPSIS
    Live Authentication & Password Isolation Integration Test Suite
.DESCRIPTION
    Verifies that resetting/changing the password on Account A ONLY affects Account A
    and NEVER changes or invalidates the password of Account B.
#>

$ErrorActionPreference = 'Stop'
$baseUrl = 'https://api.brisk.ie'
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host "  BRISK LIVE AUTH & PASSWORD ISOLATION TEST SUITE" -ForegroundColor Cyan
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

$emailA = "test.auth.a.$ts@brisk.ie"
$phoneA = "+35387" + ($ts % 10000000).ToString("D7")
$emailB = "test.auth.b.$ts@brisk.ie"
$phoneB = "+35386" + ($ts % 10000000).ToString("D7")
$initialPass = "Brisk@123aa"
$newPassA = "Brisk@999zz"

# 1. Admin login & create 2 verified test accounts
Write-Host "`n[Suite 1: Create Two Verified Test Accounts]" -ForegroundColor Yellow
$adminLogin = Invoke-RestMethod -Uri "$baseUrl/admin/auth/login" -Method Post -Body '{"email":"admin@brisk.ie","password":"Password1!"}' -ContentType 'application/json'
$adminHeaders = @{ Authorization = "Bearer $($adminLogin.data.tokens.accessToken)" }

$custA = Invoke-RestMethod -Uri "$baseUrl/admin/customers" -Method Post -Headers $adminHeaders -ContentType 'application/json' -Body (@{
    fullName = "Auth Test User A"
    email = $emailA
    primaryPhone = $phoneA
    status = "ACTIVE"
    emailVerified = $true
    phoneVerified = $true
} | ConvertTo-Json)

$custB = Invoke-RestMethod -Uri "$baseUrl/admin/customers" -Method Post -Headers $adminHeaders -ContentType 'application/json' -Body (@{
    fullName = "Auth Test User B"
    email = $emailB
    primaryPhone = $phoneB
    status = "ACTIVE"
    emailVerified = $true
    phoneVerified = $true
} | ConvertTo-Json)

Assert-Test -Name "Test Account A created and verified" -Condition { $custA.success -eq $true }
Assert-Test -Name "Test Account B created and verified" -Condition { $custB.success -eq $true }

# 2. Set initial password (Brisk@123aa) on both accounts via Forgot/Reset Password
Write-Host "`n[Suite 2: Set Initial Password on Both Accounts & Verify Login]" -ForegroundColor Yellow
$null = Invoke-RestMethod -Uri "$baseUrl/auth/forgot-password" -Method Post -Body (@{ mobileNumber = $phoneA } | ConvertTo-Json) -ContentType 'application/json'
$null = Invoke-RestMethod -Uri "$baseUrl/auth/reset-password" -Method Post -Body (@{ mobileNumber = $phoneA; code = "123456"; newPassword = $initialPass; confirmPassword = $initialPass } | ConvertTo-Json) -ContentType 'application/json'

$null = Invoke-RestMethod -Uri "$baseUrl/auth/forgot-password" -Method Post -Body (@{ mobileNumber = $phoneB } | ConvertTo-Json) -ContentType 'application/json'
$null = Invoke-RestMethod -Uri "$baseUrl/auth/reset-password" -Method Post -Body (@{ mobileNumber = $phoneB; code = "123456"; newPassword = $initialPass; confirmPassword = $initialPass } | ConvertTo-Json) -ContentType 'application/json'

$loginA1 = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $emailA; password = $initialPass } | ConvertTo-Json) -ContentType 'application/json'
$loginB1 = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $emailB; password = $initialPass } | ConvertTo-Json) -ContentType 'application/json'

Assert-Test -Name "Account A logs in with initial password" -Condition { $loginA1.success -eq $true }
Assert-Test -Name "Account B logs in with initial password" -Condition { $loginB1.success -eq $true }

# 3. Reset Password ONLY for Account A
Write-Host "`n[Suite 3: Change Password on Account A Only]" -ForegroundColor Yellow
$forgotA = Invoke-RestMethod -Uri "$baseUrl/auth/forgot-password" -Method Post -Body (@{ mobileNumber = $phoneA } | ConvertTo-Json) -ContentType 'application/json'
Assert-Test -Name "Forgot password triggered for Account A" -Condition { $forgotA.success -eq $true }

$resetA = Invoke-RestMethod -Uri "$baseUrl/auth/reset-password" -Method Post -Body (@{
    mobileNumber = $phoneA
    code = "123456"
    newPassword = $newPassA
    confirmPassword = $newPassA
} | ConvertTo-Json) -ContentType 'application/json'
Assert-Test -Name "Password reset succeeded for Account A" -Condition { $resetA.success -eq $true }

# 4. Verify Account A Updated & Account B Completely Unaffected
Write-Host "`n[Suite 4: Verify Password Isolation (Account A vs Account B)]" -ForegroundColor Yellow

$loginANew = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $emailA; password = $newPassA } | ConvertTo-Json) -ContentType 'application/json'
Assert-Test -Name "Account A logs in with NEW password" -Condition { $loginANew.success -eq $true }

Assert-Test -Name "Account A OLD password is rejected (401)" -Condition {
    try {
        $null = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $emailA; password = $initialPass } | ConvertTo-Json) -ContentType 'application/json'
        return $false
    } catch {
        return ($_.Exception.Response.StatusCode.value__ -eq 401)
    }
}

$loginBAfter = Invoke-RestMethod -Uri "$baseUrl/auth/login" -Method Post -Body (@{ email = $emailB; password = $initialPass } | ConvertTo-Json) -ContentType 'application/json'
Assert-Test -Name "Account B STILL logs in with its ORIGINAL password (100% isolated)" -Condition { $loginBAfter.success -eq $true }

# 5. Summary
Write-Host "`n====================================================" -ForegroundColor Cyan
Write-Host "  AUTH ISOLATION TEST SUMMARY: $passed Passed, $failed Failed" -ForegroundColor $(if ($failed -eq 0) { "Green" } else { "Red" })
Write-Host "====================================================" -ForegroundColor Cyan

if ($failed -gt 0) {
    exit 1
}

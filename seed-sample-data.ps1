# Adds clearly fake sample staff, interns and payments to a RUNNING portal, through its API.
#   .\seed-sample-data.ps1                       uses http://localhost:8081
#   .\seed-sample-data.ps1 -BaseUrl http://localhost:8080
# Signs in as the admin from rust\.env. Safe to run twice: people whose email already exists are skipped.
# Generated passwords are printed once and are not saved anywhere.
param([string]$BaseUrl = 'http://localhost:8081')

$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot 'rust\.env'
$cfg = @{}
Get-Content $envFile | ForEach-Object {
    $i = $_.IndexOf('=')
    if ($i -gt 0) { $cfg[$_.Substring(0, $i).Trim()] = $_.Substring($i + 1).Trim() }
}

# The server marks its session cookie Secure, which PowerShell's web cmdlets will not keep over
# plain http, so requests go through curl.exe (built into Windows) with a cookie jar.
$jar = Join-Path $env:TEMP ("amdg-seed-" + [guid]::NewGuid().ToString('N') + '.txt')
function Call($method, $path, $body) {
    $curl = @('-s', '-S', '-X', $method, '-b', $jar, '-c', $jar, '-H', 'Content-Type: application/json',
              '-w', "`n%{http_code}")
    $tmp = $null
    if ($null -ne $body) {
        $tmp = Join-Path $env:TEMP ("amdg-body-" + [guid]::NewGuid().ToString('N') + '.json')
        [IO.File]::WriteAllText($tmp, ($body | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
        $curl += @('--data-binary', "@$tmp")
    }
    $out = & curl.exe @curl "$BaseUrl$path"
    if ($tmp) { Remove-Item $tmp -ErrorAction SilentlyContinue }
    $lines = @($out)
    $code = [int]$lines[-1]
    $text = ($lines[0..($lines.Count - 2)] -join "`n")
    if ($code -ge 400) { throw "$method $path -> $code $text" }
    if ($text) { $text | ConvertFrom-Json }
}

try {
Call 'POST' '/api/login' @{ email = $cfg.ADMIN_EMAIL; password = $cfg.ADMIN_PASSWORD } | Out-Null
$list = Call 'GET' '/api/staff?filter=All&q='
$existing = @($list | Where-Object { $_ -and $_.email } | ForEach-Object { ([string]$_.email).ToLower() })

$people = @(
    @{ name = 'Asha Menon';     email = 'asha.menon@sample.amdg.test';     position = 'Staff';      role = 'Operations Manager'; department = 'Operations'; rate = 1800; join = '2024-04-01'; dob = '1991-03-14'; mobile = '9000000001' },
    @{ name = 'Rohan Iyer';     email = 'rohan.iyer@sample.amdg.test';     position = 'Staff';      role = 'Senior Accountant';  department = 'Finance';    rate = 1600; join = '2024-07-15'; dob = '1989-11-02'; mobile = '9000000002' },
    @{ name = 'Meera Nair';     email = 'meera.nair@sample.amdg.test';     position = 'Staff';      role = 'HR Executive';       department = 'People';     rate = 1400; join = '2025-01-06'; dob = '1994-06-21'; mobile = '9000000003' },
    @{ name = 'Karan Shah';     email = 'karan.shah@sample.amdg.test';     position = 'Staff';      role = 'Site Supervisor';    department = 'Operations'; rate = 1500; join = '2025-05-19'; dob = '1992-09-30'; mobile = '9000000004' },
    @{ name = 'Divya Pillai';   email = 'divya.pillai@sample.amdg.test';   position = 'Internship'; role = 'Design Intern';     department = 'Marketing';  rate = 500;  join = '2026-06-01'; dob = '2003-02-11'; mobile = '9000000005' },
    @{ name = 'Arjun Reddy';    email = 'arjun.reddy@sample.amdg.test';    position = 'Internship'; role = 'Data Intern';       department = 'Finance';    rate = 500;  join = '2026-07-01'; dob = '2002-12-05'; mobile = '9000000006' },
    @{ name = 'Sneha Kulkarni'; email = 'sneha.kulkarni@sample.amdg.test'; position = 'Internship'; role = 'Content Intern';    department = 'Marketing';  rate = 450;  join = '2026-09-14'; dob = '2003-08-27'; mobile = '9000000007' }
)

$created = @()
foreach ($p in $people) {
    if ($existing -contains $p.email) { Write-Host "skip (exists): $($p.name)"; continue }
    $res = Call 'POST' '/api/staff' @{
        name = $p.name; email = $p.email; mobile = $p.mobile; dob = $p.dob; join_date = $p.join
        position = $p.position; role = $p.role; department = $p.department
        address = 'Sample address, Kochi, Kerala'; notes = 'Sample data'; daily_rate = $p.rate; password = ''
    }
    $created += [pscustomobject]@{ id = $res.id; name = $p.name; email = $p.email; password = $res.generated_password; rate = $p.rate; position = $p.position }
}

# A few payments for the paid-staff in the last two months.
foreach ($c in ($created | Where-Object { $_.position -eq 'Staff' })) {
    foreach ($m in @(@{ period = '2026-10'; paid = '2026-11-02' }, @{ period = '2026-11'; paid = '2026-12-02' })) {
        Call 'POST' '/api/payments' @{ staff_id = $c.id; period = $m.period; amount = $c.rate * 22; paid_on = $m.paid; note = 'Sample payment' } | Out-Null
    }
}

# Placeholder 3:4 portraits (sample-data\photos\<name>.png) for sample people who have no photo yet.
# The server crops every upload to 3:4, so any photo shape ends up the same size on the card.
$now = @(Call 'GET' '/api/staff?filter=All&q=') | Where-Object { $_ -and $_.email }
$photos = 0
foreach ($p in $people) {
    $row = $now | Where-Object { ([string]$_.email).ToLower() -eq $p.email } | Select-Object -First 1
    $file = Join-Path $PSScriptRoot ("sample-data\photos\" + ($p.email -replace '@.*$', '') + '.png')
    if ($row -and -not $row.photo_id -and (Test-Path $file)) {
        $out = & curl.exe -s -S -o NUL -w '%{http_code}' -b $jar -c $jar -F "photo=@$file;type=image/png" "$BaseUrl/api/staff/$($row.id)/photo"
        if ([int]$out -ge 400) { throw "photo upload for $($p.name) -> $out" }
        $photos++
    }
}
Write-Host "Uploaded $photos sample photos."
# Pay changes (effective-dated) and bonuses, applied once per person. Needs the salary API of this version.
$salaryPlan = @(
    @{ email = 'asha.menon@sample.amdg.test'; rate = 2000; from = '2026-11-15'; reason = 'Annual review' },
    @{ email = 'rohan.iyer@sample.amdg.test'; rate = 1750; from = '2026-12-01'; reason = 'Promoted to senior role' }
)
$bonusPlan = @(
    @{ email = 'asha.menon@sample.amdg.test';  period = '2026-11'; amount = 5000; on = '2026-12-05'; reason = 'Festival bonus' },
    @{ email = 'meera.nair@sample.amdg.test';  period = '2026-10'; amount = 3000; on = '2026-11-03'; reason = 'Recruitment target met' },
    @{ email = 'karan.shah@sample.amdg.test';  period = '2026-11'; amount = 2500; on = '2026-12-05'; reason = 'Site safety record' }
)
function IdOf($email) { ($now | Where-Object { ([string]$_.email).ToLower() -eq $email } | Select-Object -First 1).id }
$changes = 0
foreach ($c in $salaryPlan) {
    $sid = IdOf $c.email
    if (-not $sid) { continue }
    if (@((Call 'GET' "/api/staff/$sid/salary").rates).Count -le 1) {
        Call 'POST' "/api/staff/$sid/salary" @{ effective_from = $c.from; daily_rate = $c.rate; reason = $c.reason } | Out-Null
        $changes++
    }
}
foreach ($b in $bonusPlan) {
    $sid = IdOf $b.email
    if (-not $sid) { continue }
    if (@((Call 'GET' "/api/staff/$sid/salary").bonuses).Count -eq 0) {
        Call 'POST' "/api/staff/$sid/bonus" @{ period = $b.period; amount = $b.amount; awarded_on = $b.on; reason = $b.reason } | Out-Null
        $changes++
    }
}
Write-Host "Applied $changes salary/bonus entries."
Write-Host "Created $($created.Count) sample people."
$created | Select-Object id, name, email, password | Format-Table -AutoSize
} finally {
    Remove-Item $jar -ErrorAction SilentlyContinue
}

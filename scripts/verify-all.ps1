param(
  [string]$Serial = '',
  [string]$SdkRoot = '',
  [string]$Keystore = '',
  [string]$KeystorePassword = '',
  [string]$KeyAlias = '',
  [string]$KeyPassword = '',
  [string]$Output = '',
  [string]$ApplicationId = 'com.juitar.app.dev',
  [int]$VersionCode = 27,
  [string]$VersionName = '0.3.0-rc1.dev',
  [string]$Screenshot = '',
  [switch]$SkipAndroidSmoke
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot

function Resolve-SafeSdkRoot {
  param([string]$Explicit)
  if ($Explicit -and (Test-Path $Explicit)) { return $Explicit }
  if ($env:ANDROID_SDK_ROOT -and (Test-Path $env:ANDROID_SDK_ROOT)) { return $env:ANDROID_SDK_ROOT }
  if ($env:ANDROID_HOME -and (Test-Path $env:ANDROID_HOME)) { return $env:ANDROID_HOME }
  $defaultLocal = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
  if (Test-Path $defaultLocal) { return $defaultLocal }
  throw 'ANDROID_SDK_NOT_FOUND: pass -SdkRoot or set ANDROID_SDK_ROOT / ANDROID_HOME.'
}

$resolvedSdk = Resolve-SafeSdkRoot -Explicit $SdkRoot
$env:ANDROID_SDK_ROOT = $resolvedSdk
$env:ANDROID_HOME = $resolvedSdk

$resolvedKeystore = if ($Keystore) { $Keystore } elseif ($env:JUITAR_KEYSTORE) { $env:JUITAR_KEYSTORE } else { '' }
$resolvedStorePass = if ($KeystorePassword) { $KeystorePassword } elseif ($env:JUITAR_KEYSTORE_PASSWORD) { $env:JUITAR_KEYSTORE_PASSWORD } else { '' }
$resolvedKeyAlias = if ($KeyAlias) { $KeyAlias } elseif ($env:JUITAR_KEY_ALIAS) { $env:JUITAR_KEY_ALIAS } else { 'juitar-dev' }
$resolvedKeyPass = if ($KeyPassword) { $KeyPassword } elseif ($env:JUITAR_KEY_PASSWORD) { $env:JUITAR_KEY_PASSWORD } else { $resolvedStorePass }

if (-not $resolvedKeystore -or -not (Test-Path $resolvedKeystore)) {
  throw 'KEYSTORE_REQUIRED: pass -Keystore (or set JUITAR_KEYSTORE) pointing to an out-of-repo signing keystore. Never silently generate or reuse release keystores.'
}
if (-not $resolvedStorePass) {
  throw 'KEYSTORE_PASSWORD_REQUIRED: pass -KeystorePassword or set JUITAR_KEYSTORE_PASSWORD.'
}

if (-not $Output) {
  $Output = Join-Path $repoRoot "android-lite\build\Juitar-$VersionName.apk"
}
$resolvedOutputFull = [System.IO.Path]::GetFullPath($Output)
$protectedReleaseDir = [System.IO.Path]::GetFullPath((Join-Path $repoRoot 'release-apk'))
if ($resolvedOutputFull.StartsWith($protectedReleaseDir, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "PROTECTED_RELEASE_OUTPUT_BLOCKED: verify-all.ps1 refuses to write inside release-apk ($resolvedOutputFull). Pass an isolated -Output path."
}

if (-not $SkipAndroidSmoke -and -not $Serial) {
  throw 'ANDROID_SERIAL_REQUIRED: pass -Serial <adb-serial> (e.g. emulator-5554) or -SkipAndroidSmoke to avoid silently picking an unintended device.'
}

if (-not $Screenshot) {
  $Screenshot = Join-Path ([System.IO.Path]::GetDirectoryName($resolvedOutputFull)) 'android-smoke-verify.png'
}

Write-Output "=== [1/5] npm run test ==="
npm run test
if ($LASTEXITCODE -ne 0) { throw 'TEST_FAILED' }

Write-Output "=== [2/5] npm run build ==="
npm run build
if ($LASTEXITCODE -ne 0) { throw 'BUILD_FAILED' }

Write-Output "=== [3/5] Isolated Android APK build ($ApplicationId / $VersionName / $VersionCode) ==="
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot 'android-lite\build.ps1') `
  -SdkRoot $resolvedSdk `
  -ApplicationId $ApplicationId `
  -VersionCode $VersionCode `
  -VersionName $VersionName `
  -Keystore $resolvedKeystore `
  -KeystorePassword $resolvedStorePass `
  -KeyAlias $resolvedKeyAlias `
  -KeyPassword $resolvedKeyPass `
  -Output $resolvedOutputFull
$apkCode = $LASTEXITCODE
$ErrorActionPreference = $prevEap
if ($apkCode -ne 0) { throw 'APK_BUILD_FAILED' }

Write-Output "=== [4/5] npm run verify:release ==="
npm run verify:release
if ($LASTEXITCODE -ne 0) { throw 'RELEASE_ASSET_CHECK_FAILED' }

if (-not $SkipAndroidSmoke) {
  Write-Output "=== [5/5] Isolated Android smoke verification ($Serial) ==="
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot 'scripts\verify-android.ps1') `
    -Serial $Serial `
    -SdkRoot $resolvedSdk `
    -ApplicationId $ApplicationId `
    -Apk $resolvedOutputFull `
    -Screenshot $Screenshot
  $smokeCode = $LASTEXITCODE
  $ErrorActionPreference = $prevEap
  if ($smokeCode -ne 0) { throw 'ANDROID_SMOKE_FAILED' }
} else {
  Write-Output "=== [5/5] Android smoke skipped (-SkipAndroidSmoke) ==="
}

Write-Output "Juitar full isolated verification passed: $resolvedOutputFull ($ApplicationId $VersionName/$VersionCode)"

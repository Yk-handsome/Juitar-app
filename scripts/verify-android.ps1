param(
  [string]$Serial = "",
  [string]$Apk = "",
  [string]$ApplicationId = "com.juitar.app.dev",
  [string]$Screenshot = "",
  [string]$SdkRoot = ""
)
$ErrorActionPreference = 'Stop'

function Resolve-AdbPath([string]$ExplicitSdkRoot) {
  $candidates = @()
  if ($ExplicitSdkRoot) { $candidates += (Join-Path $ExplicitSdkRoot 'platform-tools\adb.exe') }
  if ($env:ANDROID_SDK_ROOT) { $candidates += (Join-Path $env:ANDROID_SDK_ROOT 'platform-tools\adb.exe') }
  if ($env:ANDROID_HOME) { $candidates += (Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe') }
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe') }
  foreach ($item in $candidates) {
    if ($item -and (Test-Path $item)) { return $item }
  }
  return $null
}

$adb = Resolve-AdbPath $SdkRoot
if ([string]::IsNullOrWhiteSpace($adb)) { throw 'ADB_NOT_FOUND: set ANDROID_SDK_ROOT or pass -SdkRoot' }

if ([string]::IsNullOrWhiteSpace($Apk)) {
  throw 'APK_REQUIRED: pass -Apk <path-to-dev-apk> (refusing to default to production release-apk)'
}
if (!(Test-Path $Apk)) { throw "APK_NOT_FOUND: $Apk" }

if ([string]::IsNullOrWhiteSpace($Screenshot)) {
  $Screenshot = Join-Path $env:TEMP ("juitar-android-smoke-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".png")
}

$deviceLines = (& $adb devices -l) | Where-Object { $_ -match '\bdevice\b' }
if ($LASTEXITCODE -ne 0) { throw 'ADB_DEVICES_FAILED' }
$onlineSerials = @($deviceLines | ForEach-Object { ($_ -split '\s+')[0] } | Where-Object { $_ })
if ($onlineSerials.Count -eq 0) { throw 'NO_ONLINE_ANDROID_DEVICE' }

if ([string]::IsNullOrWhiteSpace($Serial)) {
  if ($onlineSerials.Count -gt 1) {
    throw ("MULTIPLE_ANDROID_DEVICES: pass -Serial explicitly. Online: " + ($onlineSerials -join ', '))
  }
  $Serial = $onlineSerials[0]
} elseif ($onlineSerials -notcontains $Serial) {
  throw ("TARGET_SERIAL_NOT_ONLINE: $Serial. Online: " + ($onlineSerials -join ', '))
}

$target = @('-s', $Serial)
Write-Output "Target device: $Serial | ApplicationId: $ApplicationId | APK: $Apk"

& $adb @target install -r $Apk | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'ADB_INSTALL_FAILED' }

$since = ((& $adb @target shell "date '+%m-%d %H:%M:%S.000'") -join '').Trim()
& $adb @target shell am force-stop $ApplicationId | Out-Null
& $adb @target shell am start -W -n "$ApplicationId/com.juitar.app.MainActivity" | Out-Host
if ($LASTEXITCODE -ne 0) {
  & $adb @target shell monkey -p $ApplicationId 1 2>&1 | Out-Host
}
Start-Sleep -Seconds 4

$version = & $adb @target shell dumpsys package $ApplicationId | Select-String -Pattern 'versionCode=|versionName='
$logs = if ($since) { & $adb @target logcat -d -T $since -s JuitarWeb '*:S' } else { & $adb @target logcat -d -s JuitarWeb '*:S' }
$logsText = $logs -join [Environment]::NewLine
if ($logsText -match 'FileNotFoundException.*worker|FileNotFoundException.*pdf\.worker|onReceivedError|谱面错误|MIME type|Failed to load module script') {
  $logs | Out-Host
  throw 'ANDROID_RUNTIME_ASSET_ERROR'
}

$focus = (& $adb @target shell dumpsys window) -join [Environment]::NewLine
$expectedA = "$ApplicationId/com.juitar.app.MainActivity"
$expectedB = "$ApplicationId/.MainActivity"
if (-not ($focus.Contains($expectedA) -or $focus.Contains($expectedB))) {
  throw "ANDROID_ACTIVITY_NOT_ACTIVE: expected $expectedA or $expectedB"
}

$escapedPkg = [regex]::Escape($ApplicationId)
$view = (& $adb @target shell cmd package query-activities --brief -a android.intent.action.VIEW -c android.intent.category.DEFAULT -t image/png) -join [Environment]::NewLine
if ($view -notmatch "$escapedPkg/(com\.juitar\.app)?\.MainActivity") { throw 'ANDROID_VIEW_INTENT_NOT_REGISTERED' }

$send = (& $adb @target shell cmd package query-activities --brief -a android.intent.action.SEND_MULTIPLE -c android.intent.category.DEFAULT -t image/png) -join [Environment]::NewLine
if ($send -notmatch "$escapedPkg/(com\.juitar\.app)?\.MainActivity") { throw 'ANDROID_SEND_MULTIPLE_INTENT_NOT_REGISTERED' }

Write-Output 'Android smoke verification passed'
$version | Out-Host
$logs | Select-Object -Last 20 | Out-Host
New-Item -ItemType Directory -Force (Split-Path $Screenshot -Parent) | Out-Null
cmd /c "`"$adb`" -s $Serial exec-out screencap -p > `"$Screenshot`""
if ($LASTEXITCODE -ne 0) { throw 'SCREENCAP_FAILED' }
Write-Output "Screenshot: $Screenshot"

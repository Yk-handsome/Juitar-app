param(
  [string]$Serial = "",
  [string]$Apk = "",
  [string]$ApplicationId = "com.juitar.app.dev",
  [string]$Screenshot = "",
  [string]$SdkRoot = ""
)
$ErrorActionPreference = 'Stop'

$candidates = @()
if ($SdkRoot) { $candidates += (Join-Path $SdkRoot 'platform-tools\adb.exe') }
if ($env:ANDROID_SDK_ROOT) { $candidates += (Join-Path $env:ANDROID_SDK_ROOT 'platform-tools\adb.exe') }
if ($env:ANDROID_HOME) { $candidates += (Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe') }
$cmd = Get-Command adb -ErrorAction SilentlyContinue
if ($cmd) { $candidates += $cmd.Source }
if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe') }
$adb = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ([string]::IsNullOrWhiteSpace($adb)) { throw 'ADB_NOT_FOUND: set ANDROID_SDK_ROOT or pass -SdkRoot' }

$lines = & $adb devices -l
if ($LASTEXITCODE -ne 0) { throw 'ADB_DEVICES_FAILED' }
if ([string]::IsNullOrWhiteSpace($Serial)) {
  $realDevices = @($lines | Where-Object { $_ -match '\bdevice\b' -and $_ -notmatch '^emulator-' -and $_ -notmatch 'model:sdk_gphone' })
  if ($realDevices.Count -eq 0) { throw 'NO_REAL_ANDROID_DEVICE: connect a phone with USB debugging enabled' }
  if ($realDevices.Count -gt 1) {
    throw ("MULTIPLE_REAL_DEVICES: pass -Serial explicitly. Candidates:`n" + ($realDevices -join "`n"))
  }
  $Serial = ($realDevices[0] -split '\s+')[0]
}
Write-Output "Using real Android device: $Serial"
$args = @('-Serial', $Serial, '-ApplicationId', $ApplicationId)
if (-not [string]::IsNullOrWhiteSpace($Apk)) { $args += @('-Apk', $Apk) }
if (-not [string]::IsNullOrWhiteSpace($Screenshot)) { $args += @('-Screenshot', $Screenshot) }
if (-not [string]::IsNullOrWhiteSpace($SdkRoot)) { $args += @('-SdkRoot', $SdkRoot) }
powershell -ExecutionPolicy Bypass -File "$PSScriptRoot\verify-android.ps1" @args
if ($LASTEXITCODE -ne 0) { throw 'REAL_ANDROID_SMOKE_FAILED' }

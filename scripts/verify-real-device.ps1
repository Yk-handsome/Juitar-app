param(
  [string]$Serial = "",
  [string]$Apk = ""
)
$ErrorActionPreference = 'Stop'
$adb = Get-ChildItem -Path "$env:LOCALAPPDATA\Android\Sdk" -Filter adb.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
if ([string]::IsNullOrWhiteSpace($adb)) { throw 'ADB_NOT_FOUND' }
$lines = & $adb devices -l
if ($LASTEXITCODE -ne 0) { throw 'ADB_DEVICES_FAILED' }
if ([string]::IsNullOrWhiteSpace($Serial)) {
  $real = $lines | Where-Object { $_ -match '\bdevice\b' -and $_ -notmatch '^emulator-' -and $_ -notmatch 'model:sdk_gphone' } | Select-Object -First 1
  if (!$real) { throw 'NO_REAL_ANDROID_DEVICE: connect a phone with USB debugging enabled' }
  $Serial = ($real -split '\s+')[0]
}
Write-Output "Using real Android device: $Serial"
$args = @('-Serial', $Serial)
if (-not [string]::IsNullOrWhiteSpace($Apk)) { $args += @('-Apk', $Apk) }
powershell -ExecutionPolicy Bypass -File "$PSScriptRoot\verify-android.ps1" @args
if ($LASTEXITCODE -ne 0) { throw 'REAL_ANDROID_SMOKE_FAILED' }

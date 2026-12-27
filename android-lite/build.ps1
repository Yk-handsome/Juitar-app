param(
  [string]$SdkRoot = $(if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } elseif ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "" }),
  [string]$Output = "",
  [string]$ApplicationId = "com.juitar.app.dev",
  [string]$Keystore = $env:JUITAR_KEYSTORE,
  [string]$KeystorePassword = $env:JUITAR_KEYSTORE_PASSWORD,
  [string]$KeyPassword = $env:JUITAR_KEY_PASSWORD,
  [string]$KeyAlias = $env:JUITAR_KEY_ALIAS,
  [int]$VersionCode = 22,
  [string]$VersionName = "0.3.0-r2.dev",
  [switch]$SkipWebBuild,
  [switch]$AllowReleaseOutput
)
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($SdkRoot)) {
  throw 'ANDROID_SDK_ROOT (or -SdkRoot) is required'
}
if ([string]::IsNullOrWhiteSpace($Keystore)) {
  throw 'Keystore is required via -Keystore or $env:JUITAR_KEYSTORE (refusing to fall back to release keystore path)'
}
if (!(Test-Path $Keystore)) {
  throw "KEYSTORE_NOT_FOUND: $Keystore (refusing to auto-generate a release keystore)"
}
if ([string]::IsNullOrWhiteSpace($KeystorePassword)) {
  throw 'Keystore password is required via -KeystorePassword or $env:JUITAR_KEYSTORE_PASSWORD'
}
if ([string]::IsNullOrWhiteSpace($KeyPassword)) { $KeyPassword = $KeystorePassword }
if ([string]::IsNullOrWhiteSpace($KeyAlias)) { $KeyAlias = 'juitar-dev' }

$root = Split-Path -Parent $PSScriptRoot
$build = Join-Path $PSScriptRoot 'build'
if ([string]::IsNullOrWhiteSpace($Output)) {
  $Output = Join-Path $build ("Juitar-" + $VersionName + ".apk")
}
$resolvedOutput = if ([System.IO.Path]::IsPathRooted($Output)) { $Output } else { Join-Path $root $Output }
$releaseDir = [System.IO.Path]::GetFullPath((Join-Path $root 'release-apk'))
$fullOutputPath = [System.IO.Path]::GetFullPath($resolvedOutput)
if ($fullOutputPath.StartsWith($releaseDir, [System.StringComparison]::OrdinalIgnoreCase) -and -not $AllowReleaseOutput) {
  throw "Refusing to write into tracked release-apk directory without -AllowReleaseOutput: $fullOutputPath"
}
if ($ApplicationId -eq 'com.juitar.app' -and -not $AllowReleaseOutput) {
  throw "Refusing to build production applicationId com.juitar.app without -AllowReleaseOutput"
}

$bt = Join-Path $SdkRoot 'build-tools/36.0.0'
$platform = Join-Path $SdkRoot 'platforms/android-37.0'
if (!(Test-Path $bt)) { throw "BUILD_TOOLS_NOT_FOUND: $bt" }
if (!(Test-Path $platform)) { throw "ANDROID_PLATFORM_NOT_FOUND: $platform" }

$javac = (Get-Command javac -ErrorAction SilentlyContinue).Source
if ([string]::IsNullOrWhiteSpace($javac) -and $env:JAVA_HOME) {
  $javac = Join-Path $env:JAVA_HOME 'bin/javac.exe'
}
if ([string]::IsNullOrWhiteSpace($javac) -or !(Test-Path $javac)) {
  throw 'JAVAC_NOT_FOUND: set JAVA_HOME or PATH to JDK 21'
}

New-Item -ItemType Directory -Force (Join-Path $build 'compiled'),(Join-Path $build 'gen'),(Join-Path $build 'classes'),(Join-Path $build 'dex'),(Join-Path $build 'package') | Out-Null

if (-not $SkipWebBuild) {
  $env:VITE_BASE = './'
  Push-Location $root
  try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'WEB_BUILD_FAILED' }
  } finally {
    Pop-Location
    Remove-Item Env:VITE_BASE -ErrorAction SilentlyContinue
  }
}

& (Join-Path $bt 'aapt2.exe') compile --dir (Join-Path $PSScriptRoot 'res') -o (Join-Path $build 'compiled/res.zip')
if ($LASTEXITCODE -ne 0) { throw 'AAPT2_COMPILE_FAILED' }

$linkArgs = @(
  'link',
  '-I', (Join-Path $platform 'android.jar'),
  '-R', (Join-Path $build 'compiled/res.zip'),
  '--auto-add-overlay',
  '--version-code', "$VersionCode",
  '--version-name', $VersionName,
  '--manifest', (Join-Path $PSScriptRoot 'AndroidManifest.xml'),
  '-o', (Join-Path $build 'linked.apk'),
  '--java', (Join-Path $build 'gen')
)
if ($ApplicationId -ne 'com.juitar.app') {
  $linkArgs += @('--rename-manifest-package', $ApplicationId)
}
& (Join-Path $bt 'aapt2.exe') @linkArgs
if ($LASTEXITCODE -ne 0) { throw 'AAPT2_LINK_FAILED' }

Get-ChildItem (Join-Path $build 'classes') -Recurse -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
& $javac -source 8 -target 8 -classpath (Join-Path $platform 'android.jar') -d (Join-Path $build 'classes') (Join-Path $PSScriptRoot 'src/com/juitar/app/MainActivity.java')
if ($LASTEXITCODE -ne 0) { throw 'JAVAC_FAILED' }

$classFiles = Get-ChildItem (Join-Path $build 'classes/com/juitar/app') -Filter '*.class' | Select-Object -ExpandProperty FullName
& (Join-Path $bt 'd8.bat') --lib (Join-Path $platform 'android.jar') --output (Join-Path $build 'dex') @classFiles
if ($LASTEXITCODE -ne 0) { throw 'D8_FAILED' }

Copy-Item (Join-Path $build 'dex/classes.dex') (Join-Path $build 'package/classes.dex') -Force
@'
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
import shutil
root = Path(r'''ROOT_PATH''')
build = Path(r'''BUILD_PATH''')
pkg = build / 'package'
res_dir = pkg / 'res'
if res_dir.exists(): shutil.rmtree(res_dir)
with ZipFile(build / 'linked.apk') as z:
    for name in z.namelist():
        if name in ('AndroidManifest.xml', 'resources.arsc') or name.startswith('res/'):
            if name.endswith('/'): continue
            target = pkg / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(name))
assets = pkg / 'assets' / 'dist'
if assets.exists(): shutil.rmtree(assets)
shutil.copytree(root / 'dist', assets)
with ZipFile(build / 'base.apk', 'w') as z:
    for p in pkg.rglob('*'):
        if p.is_file():
            rel = p.relative_to(pkg).as_posix()
            mode = ZIP_STORED if (rel in ('AndroidManifest.xml', 'resources.arsc', 'classes.dex') or (rel.startswith('res/') and rel.endswith('.png'))) else ZIP_DEFLATED
            z.write(p, rel, compress_type=mode)
'@.Replace('ROOT_PATH', $root).Replace('BUILD_PATH', $build) | python -
if ($LASTEXITCODE -ne 0) { throw 'APK_PACKAGE_FAILED' }

& (Join-Path $bt 'zipalign.exe') -f -p 4 (Join-Path $build 'base.apk') (Join-Path $build 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'ZIPALIGN_FAILED' }

New-Item -ItemType Directory -Force (Split-Path $fullOutputPath -Parent) | Out-Null
& (Join-Path $bt 'apksigner.bat') sign --ks $Keystore --ks-pass ('pass:' + $KeystorePassword) --key-pass ('pass:' + $KeyPassword) --ks-key-alias $KeyAlias --out $fullOutputPath (Join-Path $build 'aligned.apk')
if ($LASTEXITCODE -ne 0) { throw 'APKSIGNER_SIGN_FAILED' }

& (Join-Path $bt 'apksigner.bat') verify --verbose $fullOutputPath
if ($LASTEXITCODE -ne 0) { throw 'APKSIGNER_VERIFY_FAILED' }

$hash = (Get-FileHash -Algorithm SHA256 $fullOutputPath).Hash.ToLowerInvariant()
Write-Output "Built APK: $fullOutputPath"
Write-Output "ApplicationId: $ApplicationId"
Write-Output "Version: $VersionName ($VersionCode)"
Write-Output "SHA256: $hash"

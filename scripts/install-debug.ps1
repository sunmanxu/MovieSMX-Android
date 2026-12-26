# 手机版：构建 debug APK 并装到连着 USB 的手机上，然后冷启动。
#
# 用法：
#   .\scripts\install-debug.ps1              # 构建 + 安装 + 启动
#   .\scripts\install-debug.ps1 -SkipBuild   # 只装现成的 APK
#   .\scripts\install-debug.ps1 -SkipSync    # 只跑 gradle（不重跑 cap sync）
#
# 为什么要包一层：HyperOS 对 adb 安装会弹 com.miui.securitycenter/com.miui.permcenter.install.AdbInstallActivity，
# 不点「继续安装」就报 INSTALL_FAILED_USER_RESTRICTED: Install canceled by user。
# 这里一边装一边轮询界面，弹出来就点掉。

[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [switch]$SkipSync
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = 'cn.sunmanxu.moviesmx.unified'
$activity = 'cn.sunmanxu.moviesmx.phone.MainActivity'
$apk = Join-Path $root 'android\app\build\outputs\apk\debug\app-debug.apk'

$env:ANDROID_HOME = 'E:\AI相关\工具\android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:JAVA_HOME = 'E:\AI相关\工具\jdk-21'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\build-tools\35.0.0;" + $env:Path

if (-not $SkipBuild) {
  Push-Location $root
  if (-not $SkipSync) {
    npm run build:internal
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw '工程版前端构建失败' }
    npx cap sync android
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'cap sync 失败' }
  }
  Push-Location android
  .\gradlew.bat assembleDebug -q
  $code = $LASTEXITCODE
  Pop-Location
  Pop-Location
  if ($code -ne 0) { throw "gradle 失败（exit $code）" }
}

if (-not (Test-Path $apk)) { throw "找不到 APK：$apk" }

$out = Join-Path $env:TEMP 'smx-adb-install.out'
$err = Join-Path $env:TEMP 'smx-adb-install.err'
Remove-Item $out, $err -ErrorAction SilentlyContinue

$proc = Start-Process -FilePath 'adb' -ArgumentList @('install', '-r', $apk) `
  -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -NoNewWindow

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 1200
  if ($proc.HasExited) { break }
  # adb 往 stderr 写进度，$ErrorActionPreference=Stop 下会被当异常，包一层吞掉
  try {
    adb shell uiautomator dump /sdcard/smx-ui.xml 2>$null | Out-Null
    adb pull /sdcard/smx-ui.xml (Join-Path $env:TEMP 'smx-ui.xml') 2>$null | Out-Null
  } catch { continue }
  $uiFile = Join-Path $env:TEMP 'smx-ui.xml'
  if (-not (Test-Path $uiFile)) { continue }
  $xml = Get-Content $uiFile -Raw -Encoding utf8
  $hit = [regex]::Matches($xml, 'text="(继续安装|安装|确定|允许)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"')
  if ($hit.Count -gt 0) {
    $g = $hit[$hit.Count - 1]
    $cx = ([int]$g.Groups[2].Value + [int]$g.Groups[4].Value) / 2
    $cy = ([int]$g.Groups[3].Value + [int]$g.Groups[5].Value) / 2
    adb shell input tap $cx $cy
    break
  }
}

$proc.WaitForExit(180000) | Out-Null
$stdout = (Get-Content $out -ErrorAction SilentlyContinue) -join "`n"
if ($stdout -notmatch 'Success') {
  $stderr = (Get-Content $err -ErrorAction SilentlyContinue) -join "`n"
  throw "安装失败：`n$stdout`n$stderr"
}

adb shell am force-stop $pkg
adb shell am start -n "$pkg/$activity" | Out-Null
Write-Output "已安装并启动 $pkg"

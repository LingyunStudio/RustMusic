# RustMusic Windows 安装包一键打包（Inno Setup）
# 用法：
#   powershell -ExecutionPolicy Bypass -File installer\build.ps1              # 构建产物 + 打包
#   powershell -ExecutionPolicy Bypass -File installer\build.ps1 -SkipBuild   # 跳过构建，只用现有产物打包
# 输出：installer\output\ 下的安装包、便携 ZIP 和两个 .sig 签名

param([switch]$SkipBuild)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
# ISCC 位置：优先原固定路径，其次常见安装位置（机器级 / 用户级），最后查 PATH
$Iscc = @(
    "D:\InnoSetup6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Iscc) {
    $cmd = Get-Command iscc -ErrorAction SilentlyContinue
    if ($cmd) { $Iscc = $cmd.Source }
}
if (-not $Iscc) {
    throw "未找到 Inno Setup 编译器（ISCC.exe），请安装 Inno Setup 6"
}

if (-not $SkipBuild) {
    Set-Location $Root
    npm run tauri build
    if ($LASTEXITCODE -ne 0) { throw "tauri build 失败" }
}

$Exe = Join-Path $Root "src-tauri\target\release\rustmusic.exe"
if (-not (Test-Path $Exe)) {
    throw "未找到编译产物：$Exe（请先运行 tauri build）"
}

$Info = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Exe)
$Version = "$($Info.FileMajorPart).$($Info.FileMinorPart).$($Info.FileBuildPart)"
$Expected = (Get-Content -Raw -Encoding UTF8 (Join-Path $Root "src-tauri\tauri.conf.json") | ConvertFrom-Json).version
if ($Version -ne $Expected) { throw "程序版本 $Version 与配置 $Expected 不一致，请重新构建" }
$OutputBase = Join-Path $PSScriptRoot "output\RustMusic_${Version}_x64"
$Installer = "$OutputBase-setup.exe"
$Portable = "$OutputBase-portable.zip"

& $Iscc (Join-Path $PSScriptRoot "RustMusic.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC 打包失败" }
if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw "未找到安装包 $Installer" }

# 仅写入明确列出的文件。程序通过文件名识别便携模式，不复制任何本地数据。
Add-Type -AssemblyName System.IO.Compression.FileSystem
$TempZip = "$Portable.$PID.tmp"
$Zip = [System.IO.Compression.ZipFile]::Open($TempZip, "Create")
try {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Zip, $Exe, "RustMusic-portable.exe") | Out-Null
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Zip, (Join-Path $PSScriptRoot "portable.txt"), "README.txt") | Out-Null
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($Zip, (Join-Path $Root "LICENSE"), "LICENSE") | Out-Null
} finally {
    $Zip.Dispose()
}
Move-Item -LiteralPath $TempZip -Destination $Portable -Force

# 更新包签名（ed25519）：私钥本机保管（signing.key，不入库），签名随附件
# 上传（<安装包>.sig），客户端内置公钥验签——发布账号被盗也无法推送可安装
# 的恶意更新包。密钥缺失时首次运行自动生成（公钥需与 updater.rs 一致）
$KeyFile = Join-Path $PSScriptRoot "signing.key"
$Manifest = Join-Path $Root "src-tauri\Cargo.toml"
if (-not (Test-Path $KeyFile)) {
    cargo run --quiet --locked --manifest-path $Manifest --example asset_signer -- genkey $KeyFile
    if ($LASTEXITCODE -ne 0) { throw "签名密钥生成失败" }
    Write-Host "已生成签名密钥：$KeyFile（请离线备份；公钥须与 updater.rs 的 UPDATE_PUBKEY 一致）" -ForegroundColor Yellow
}
foreach ($Package in @($Installer, $Portable)) {
    cargo run --quiet --locked --manifest-path $Manifest --example asset_signer -- sign $Package $KeyFile
    if ($LASTEXITCODE -ne 0) { throw "签名失败 $Package" }
    Write-Host "已生成 $Package  $([math]::Round((Get-Item -LiteralPath $Package).Length / 1MB, 2)) MB" -ForegroundColor Green
}

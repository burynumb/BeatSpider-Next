$ErrorActionPreference = 'Stop'
$taskSourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskElectronDirectory = Join-Path $taskSourceRoot 'node_modules\electron'
$taskPackagePath = Join-Path $taskElectronDirectory 'package.json'
if (-not (Test-Path -LiteralPath $taskPackagePath)) { throw '请先执行 npm ci。' }
$taskVersion = (Get-Content -LiteralPath $taskPackagePath -Raw | ConvertFrom-Json).version
$taskArchiveName = "electron-v$taskVersion-win32-x64.zip"
$taskCacheDirectory = Join-Path ([IO.Path]::GetTempPath()) 'BeatSpiderNext-runtime'
New-Item -ItemType Directory -Path $taskCacheDirectory -Force | Out-Null
$taskArchivePath = Join-Path $taskCacheDirectory $taskArchiveName
$taskExpected = (Get-Content -LiteralPath (Join-Path $taskElectronDirectory 'checksums.json') -Raw | ConvertFrom-Json).$taskArchiveName
if (-not $taskExpected) { throw 'Electron 包中缺少 Windows x64 校验值。' }
$taskValid = (Test-Path -LiteralPath $taskArchivePath) -and ((Get-FileHash -LiteralPath $taskArchivePath -Algorithm SHA256).Hash -eq $taskExpected)
if (-not $taskValid) {
    $taskPendingPath = $taskArchivePath + '.download'
    Invoke-WebRequest -Uri "https://github.com/electron/electron/releases/download/v$taskVersion/$taskArchiveName" -OutFile $taskPendingPath -TimeoutSec 300
    if ((Get-FileHash -LiteralPath $taskPendingPath -Algorithm SHA256).Hash -ne $taskExpected) { throw '下载校验失败，未安装运行时。' }
    Move-Item -LiteralPath $taskPendingPath -Destination $taskArchivePath -Force
}
Expand-Archive -LiteralPath $taskArchivePath -DestinationPath (Join-Path $taskElectronDirectory 'dist') -Force
[IO.File]::WriteAllText((Join-Path $taskElectronDirectory 'path.txt'), 'electron.exe', [Text.UTF8Encoding]::new($false))
$env:ELECTRON_ZIP_DIR = $taskCacheDirectory
Write-Output 'Electron 运行时已准备并通过校验。当前终端可执行 npm start 或 npm run package。'

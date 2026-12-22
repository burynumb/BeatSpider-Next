param(
    [string]$TargetRoot = (Join-Path $PSScriptRoot '..\..'),
    [string]$CacheDirectory = (Join-Path ([IO.Path]::GetTempPath()) 'BeatSpiderNext-legacy')
)

$ErrorActionPreference = 'Stop'
$TargetRoot = [IO.Path]::GetFullPath($TargetRoot)
$CacheDirectory = [IO.Path]::GetFullPath($CacheDirectory)
$taskDestination = Join-Path $TargetRoot '程序\兼容工具'
New-Item -ItemType Directory -Path $CacheDirectory, $taskDestination -Force | Out-Null

function Get-VerifiedArtifact([string]$Name, [string]$Url, [string]$ExpectedHash) {
    $taskPath = Join-Path $CacheDirectory $Name
    if (-not (Test-Path -LiteralPath $taskPath) -or (Get-FileHash -LiteralPath $taskPath -Algorithm SHA256).Hash -ne $ExpectedHash) {
        $taskPending = $taskPath + '.download'
        Invoke-WebRequest -Uri $Url -OutFile $taskPending -TimeoutSec 180
        if ((Get-FileHash -LiteralPath $taskPending -Algorithm SHA256).Hash -ne $ExpectedHash) {
            throw "下载文件校验失败：$Name"
        }
        Move-Item -LiteralPath $taskPending -Destination $taskPath -Force
    }
    return $taskPath
}

$taskArchive = Get-VerifiedArtifact `
    -Name 'BeatSpider-3.3.4.0.zip' `
    -Url 'https://github.com/WGzeyu/BeatSpider/releases/download/3.3.4/BeatSpider-3.3.4.0.zip' `
    -ExpectedHash '04B18B5E3FFDE411B8CAAD3DD706720DCF2C2C5F210B5D4F3853E21216E8E725'
$taskManager = Get-VerifiedArtifact `
    -Name 'Beat-Saber-Song-Folder-Manager.exe' `
    -Url 'https://github.com/WGzeyu/Beat-Saber-Song-Folder-Manager/releases/download/v5.9/Beat-Saber-Song-Folder-Manager.exe' `
    -ExpectedHash '4ADE030DCAFFCC407D82E77AEE3E82727FFD1C02B607E8640E6977ECE6F94E37'

$taskExtracted = Join-Path $CacheDirectory 'BeatSpider-3.3.4.0'
Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskExtracted -Force

function Copy-MissingFile([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Destination)) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $Destination) -Force | Out-Null
        Copy-Item -LiteralPath $Source -Destination $Destination
    }
}

foreach ($taskName in @('BeatSpider.exe', 'BeatCacher.exe')) {
    Copy-MissingFile (Join-Path $taskExtracted $taskName) (Join-Path $taskDestination $taskName)
}
Copy-MissingFile $taskManager (Join-Path $taskDestination 'Beat-Saber-Song-Folder-Manager.exe')

foreach ($taskFolder in @('Settings', '7z')) {
    $taskSourceDirectory = Join-Path $taskExtracted $taskFolder
    foreach ($taskFile in Get-ChildItem -LiteralPath $taskSourceDirectory -File -Recurse) {
        $taskRelative = $taskFile.FullName.Substring($taskSourceDirectory.Length + 1)
        Copy-MissingFile $taskFile.FullName (Join-Path (Join-Path $taskDestination $taskFolder) $taskRelative)
    }
}

Write-Output "原版兼容工具准备完成：$taskDestination"

$ErrorActionPreference = 'Stop'
$taskSourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$taskDeliveryRoot = [IO.Path]::GetFullPath((Join-Path $taskSourceRoot '..'))
$taskCompiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $taskCompiler)) {
    throw '未找到 .NET Framework C# 编译器。需要 Windows 自带的 .NET Framework 4.x。'
}
$taskOutput = Join-Path $taskDeliveryRoot '启动新版.exe'
$taskIcon = Join-Path $taskSourceRoot 'src\renderer\assets\icon.ico'
& $taskCompiler /nologo /target:winexe /optimize+ /reference:System.Windows.Forms.dll "/win32icon:$taskIcon" "/out:$taskOutput" (Join-Path $taskSourceRoot 'src\desktop\launcher.cs')
if ($LASTEXITCODE -ne 0) { throw '启动器编译失败' }
Write-Output "已生成：$taskOutput"

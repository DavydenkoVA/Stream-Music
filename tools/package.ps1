param([string]$OutputDirectory = 'artifacts\app')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
node tools/build-extension.mjs
if ($LASTEXITCODE -ne 0) { throw 'Extension generation failed' }
node tools/build-mixitup-commands.mjs
if ($LASTEXITCODE -ne 0) { throw 'Mix It Up command generation failed' }
$env:DOTNET_CLI_HOME = Join-Path $projectRoot '.build\dotnet'
$env:NUGET_PACKAGES = Join-Path $projectRoot '.build\nuget'
$output = if ([IO.Path]::IsPathRooted($OutputDirectory)) { $OutputDirectory } else { Join-Path $projectRoot $OutputDirectory }
# Bundle the installed runtime privately; no internet/runtime-pack download is needed.
dotnet publish src/StreamMusic -c Release -r win-x64 --self-contained false -p:PublishTrimmed=false -p:AppHostDotNetSearch=AppRelative -p:AppHostRelativeDotNet=runtime -o $output
if ($LASTEXITCODE -ne 0) { throw 'Publish failed' }
$dotnetRoot = Split-Path (Get-Command dotnet).Source
$runtimeVersion = Get-ChildItem (Join-Path $dotnetRoot 'shared\Microsoft.AspNetCore.App') -Directory | Where-Object Name -Match '^10\.0\.\d+$' | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
if (-not $runtimeVersion) { throw 'ASP.NET Core 10 runtime not found' }
foreach ($framework in @('Microsoft.NETCore.App','Microsoft.AspNetCore.App')) {
    $source = Join-Path $dotnetRoot "shared\$framework\$runtimeVersion"
    if (-not (Test-Path -LiteralPath $source)) { throw "Runtime missing: $source" }
    $destination = Join-Path $output "runtime\shared\$framework\$runtimeVersion"
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Copy-Item -Path "$source\*" -Destination $destination -Recurse -Force
}
$fxrVersion = Get-ChildItem (Join-Path $dotnetRoot 'host\fxr') -Directory | Where-Object Name -Match '^10\.0\.\d+$' | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
$fxrDestination = Join-Path $output "runtime\host\fxr\$fxrVersion"
New-Item -ItemType Directory -Path $fxrDestination -Force | Out-Null
Copy-Item -Path (Join-Path $dotnetRoot "host\fxr\$fxrVersion\*") -Destination $fxrDestination -Recurse -Force
foreach ($name in @('dotnet.exe','LICENSE.txt','ThirdPartyNotices.txt')) {
    Copy-Item -LiteralPath (Join-Path $dotnetRoot $name) -Destination (Join-Path $output 'runtime') -Force
}
Copy-Item -LiteralPath (Join-Path $projectRoot 'README.md') -Destination $output -Force
if (Test-Path -LiteralPath (Join-Path $projectRoot 'docs\release\Инструкция.html')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot 'docs\release\Инструкция.html') -Destination $output -Force
}
$commandOutput = Join-Path $output 'mixitup'
New-Item -ItemType Directory -Path $commandOutput -Force | Out-Null
$commandFiles = @(Get-ChildItem (Join-Path $projectRoot 'imports\mixitup') -Filter '*.miucommand' -File | Select-Object -ExpandProperty FullName)
$commandFiles += Join-Path $projectRoot 'imports\mixitup\README.md'
Copy-Item -LiteralPath $commandFiles -Destination $commandOutput -Force
$compiler = @('C:\Program Files\Inno Setup 7\ISCC.exe','C:\Program Files (x86)\Inno Setup 6\ISCC.exe',"$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $compiler) { throw 'Inno Setup compiler not found' }
& $compiler '/Qp' "/DSourceDir=$output" (Join-Path $projectRoot 'installer\StreamMusic.iss')
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed' }
Compress-Archive -Path (Join-Path $projectRoot 'extension\dist\*') -DestinationPath (Join-Path $projectRoot 'artifacts\StreamMusic-Chrome-0.2.1.zip') -Force
Compress-Archive -LiteralPath $commandFiles -DestinationPath (Join-Path $projectRoot 'artifacts\StreamMusic-MixItUp-Commands.zip') -Force

param([switch]$Test, [switch]$Package)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$env:DOTNET_CLI_HOME = Join-Path $projectRoot '.build\dotnet'
$env:NUGET_PACKAGES = Join-Path $projectRoot '.build\nuget'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
function Check-Exit { if ($LASTEXITCODE -ne 0) { throw "Command failed: $LASTEXITCODE" } }
node tools/build-extension.mjs
Check-Exit
node tools/build-mixitup-commands.mjs
Check-Exit
dotnet build StreamMusic.sln -c Release
Check-Exit
if ($Test) {
    dotnet run --project tests/StreamMusic.Tests -c Release
    Check-Exit
    node --test tests/extension.test.mjs
    Check-Exit
    node --experimental-vm-modules --test tests/worker.test.mjs
    Check-Exit
    node --test tests/overlay.test.mjs
    Check-Exit
    if (Test-Path -LiteralPath "$env:LOCALAPPDATA\MixItUp\MixItUp.Base.dll") {
        & (Join-Path $PSScriptRoot 'validate-mixitup-commands.ps1')
    }
}
if ($Package) {
    & (Join-Path $PSScriptRoot 'package.ps1'); if (-not $?) { throw 'Packaging failed' }
    if ($Test) { node tests/integration.mjs; Check-Exit }
}

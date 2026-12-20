param([string]$Version = '0.2.1')
$ErrorActionPreference = 'Stop'
if ($Version -ne '0.2.1') { throw 'Update installer and documentation version before releasing another version.' }
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$buildRoot = Join-Path $root ('.build\release-' + [DateTime]::Now.ToString('yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,6))
$appRoot = Join-Path $buildRoot 'app'
$bundleRoot = Join-Path $buildRoot "StreamMusic-$Version"
New-Item -ItemType Directory -Path $buildRoot,$bundleRoot -Force | Out-Null
& (Join-Path $PSScriptRoot 'build.ps1') -Test
if (-not $?) { throw 'Build checks failed' }
& (Join-Path $PSScriptRoot 'package.ps1') -OutputDirectory $appRoot
if (-not $?) { throw 'Packaging failed' }

$oldTestApp = $env:STREAMMUSIC_TEST_APP
$oldTrace = $env:DOTNET_HOST_TRACE
$oldTraceFile = $env:DOTNET_HOST_TRACEFILE
$traceFile = Join-Path $buildRoot 'host-trace.txt'
try {
    $env:STREAMMUSIC_TEST_APP = Join-Path $appRoot 'StreamMusic.exe'
    $env:DOTNET_HOST_TRACE = '1'
    $env:DOTNET_HOST_TRACEFILE = $traceFile
    node tests/integration.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Release integration check failed' }
} finally {
    $env:STREAMMUSIC_TEST_APP = $oldTestApp
    $env:DOTNET_HOST_TRACE = $oldTrace
    $env:DOTNET_HOST_TRACEFILE = $oldTraceFile
}
if (-not (Test-Path -LiteralPath $traceFile)) { throw 'Host tracing did not produce evidence' }
$trace = Get-Content -LiteralPath $traceFile -Raw
if (-not $trace.Contains((Join-Path $appRoot 'runtime\host\fxr'))) { throw 'Private hostfxr was not selected' }
if (-not $trace.Contains((Join-Path $appRoot 'runtime\shared\Microsoft.NETCore.App'))) { throw 'Private .NET runtime was not selected' }
if (-not $trace.Contains((Join-Path $appRoot 'runtime\shared\Microsoft.AspNetCore.App'))) { throw 'Private ASP.NET runtime was not selected' }

$installerDir = Join-Path $bundleRoot 'Установщик'
$chromeDir = Join-Path $bundleRoot 'Chrome'
$botDir = Join-Path $bundleRoot 'MixItUp'
$quickDir = Join-Path $bundleRoot 'Инструкция - кратко'
New-Item -ItemType Directory -Path $installerDir,$chromeDir,$botDir,$quickDir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $root "artifacts\StreamMusic-Setup-$Version.exe") -Destination $installerDir
Copy-Item -Path (Join-Path $root 'extension\dist\*') -Destination $chromeDir
Copy-Item -Path (Join-Path $root 'imports\mixitup\*.miucommand') -Destination $botDir
Copy-Item -LiteralPath (Join-Path $root 'docs\release\Инструкция.html') -Destination $bundleRoot
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
foreach ($name in @('НАЧАТЬ ЗДЕСЬ.txt','01-Установка.txt','02-Chrome.txt','03-MixItUp.txt','04-OBS.txt')) {
    $destination = Join-Path $quickDir $name
    $content = Get-Content -LiteralPath (Join-Path $root "docs\release\$name") -Raw
    [IO.File]::WriteAllText($destination,$content,$utf8Bom)
}
$runtimeVersion = Get-ChildItem (Join-Path $appRoot 'runtime\shared\Microsoft.NETCore.App') -Directory | Select-Object -First 1 -ExpandProperty Name
$metadata = [ordered]@{
    product='Stream Music'; version=$Version; platform='Windows x64'; builtAt=[DateTimeOffset]::Now.ToString('O')
    dotnet=$runtimeVersion; aspnetCore=$runtimeVersion; extensionVersion=(Get-Content extension/dist/manifest.json -Raw | ConvertFrom-Json).version
    distribution='framework-dependent apphost with full app-relative private .NET/ASP.NET Core runtime; no separate .NET installation required'
    trimmed=$false; sdkSelfContained=$false; windowsDependencies=@('Windows native APIs','winsqlite3.dll')
    checks=@('C# scenarios','extension/worker/overlay tests','Mix It Up validators when installed','HTTP/WebSocket integration with invalid DOTNET_ROOT paths','host trace confirms bundled hostfxr, .NET and ASP.NET')
    personalDataIncluded=$false
}
$metadata | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $bundleRoot 'Состав.json') -Encoding utf8
$hashes = Get-ChildItem -LiteralPath $bundleRoot -File -Recurse | Sort-Object FullName | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($bundleRoot,$_.FullName).Replace('\','/')
    (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $relative
}
[IO.File]::WriteAllLines((Join-Path $bundleRoot 'SHA256.txt'),$hashes,$utf8Bom)
$archive = Join-Path $root "artifacts\StreamMusic-$Version-win-x64.zip"
Compress-Archive -LiteralPath $bundleRoot -DestinationPath $archive -CompressionLevel Optimal -Force
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText(($archive + '.sha256'),($hash + '  ' + [IO.Path]::GetFileName($archive) + "`n"),$utf8Bom)
[ordered]@{archive=$archive;sha256=$hash;appRoot=$appRoot;bundleRoot=$bundleRoot;hostTrace=$traceFile} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root '.runtime\final-release-build.json') -Encoding utf8
Write-Output "Release archive: $archive"
Write-Output "SHA256: $hash"

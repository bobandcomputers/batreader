$ErrorActionPreference = 'Stop'
$setup = (Resolve-Path 'release\batreader-Windows-Setup.exe').Path
$root = Join-Path $env:LOCALAPPDATA 'Programs\batreader'
$bin = Join-Path $root 'bin'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\batreader'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'batreader.lnk'
$webShortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'batreader Web.lnk'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$oldPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (Test-Path $root) { throw 'This test needs a clean Windows account.' }

function Invoke-BatreaderSetup([string] $File) {
    $setupProcess = Start-Process -FilePath $File -ArgumentList '/S' -Wait -PassThru
    if ($setupProcess.ExitCode -ne 0) { throw "$File exited with $($setupProcess.ExitCode)" }
}

$env:BATREADER_STATE = Join-Path $env:RUNNER_TEMP 'Reader state'
$env:BATREADER_CACHE = Join-Path $env:RUNNER_TEMP 'Reader cache'
$env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
Invoke-BatreaderSetup $setup
if (!(Test-Path $shortcut) -or !(Test-Path $webShortcut) -or !(Test-Path $key)) { throw 'Missing Start or Installed apps entry' }
if (([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') -notcontains $bin) { throw 'Missing user Path entry' }
$env:Path = "$bin;$env:Path"
if ((batreader --version) -ne $version) { throw 'Wrong version' }
if (!(Test-Path "$root\app\docs\installation.md")) { throw 'Missing installation guide' }
& "$root\app\node.exe" .\packaging\test-web.mjs
if ($LASTEXITCODE -ne 0) { throw 'Browser reader failed to start' }
$file = Join-Path $env:RUNNER_TEMP 'A quiet evening.txt'
Set-Content $file 'A light shone on the water.'
if ((batreader import $file | Out-String) -notmatch '1 imported, 0 failed') { throw 'Could not import a book' }
$library = Join-Path $env:BATREADER_STATE 'library.json'
$before = Get-Content $library -Raw
Invoke-BatreaderSetup $setup
if ((batreader --version) -ne $version) { throw 'Update failed' }
Invoke-BatreaderSetup (Join-Path $root 'Uninstall.exe')
if ((Test-Path $root) -or (Test-Path $shortcut) -or (Test-Path $webShortcut) -or (Test-Path $key)) { throw 'Incomplete removal' }
if ([Environment]::GetEnvironmentVariable('Path', 'User') -cne $oldPath) { throw 'User Path was not restored' }
if ((Get-Content $library -Raw) -cne $before) { throw 'Removal changed the library' }
if (!(Get-ChildItem $env:BATREADER_CACHE -Recurse -Filter raw.bin)) { throw 'Removal deleted a book' }
Write-Output 'Windows install, update and removal passed.'

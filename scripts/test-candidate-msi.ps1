$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable Windows CI runner only' }
$msi = (Get-Item 'candidate/Bob LearnHNS 2.3.27.msi').FullName
if ((Get-FileHash $msi -Algorithm SHA256).Hash.ToLower() -ne 'baf672ab174ec9834e9d3215376a8ddcde79a95049d9293a7ab51b86604845fe') { throw 'Wrong MSI' }
$dest = Join-Path $env:RUNNER_TEMP 'bob-candidate-2327-installed'
if (Test-Path $dest) { throw 'Installation destination is not empty' }
$evidence = New-Item -ItemType Directory -Path 'installer-evidence'
$installLog = Join-Path $evidence.FullName 'install.log'
$uninstallLog = Join-Path $evidence.FullName 'uninstall.log'
$exe = Join-Path $dest 'Bob LearnHNS.exe'
$installed = $false
try {
  $process = Start-Process msiexec.exe -ArgumentList @('/i', "`"$msi`"", '/qn', '/norestart', "APPLICATIONFOLDER=`"$dest`"", '/L*v', "`"$installLog`"") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "MSI installation exited $($process.ExitCode)" }
  $installed = $true
  if (!(Test-Path $exe)) { throw 'Installed executable missing' }
  node scripts/verify-candidate-asar.cjs (Join-Path $dest 'resources/app.asar') win32 | Tee-Object -FilePath (Join-Path $evidence.FullName 'installed-provenance.json')
  if ($LASTEXITCODE -ne 0) { throw 'Installed provenance check failed' }
  node scripts/smoke-packaged-desktop.cjs $exe 2>&1 | Tee-Object -FilePath (Join-Path $evidence.FullName 'installed-smoke.log')
  if ($LASTEXITCODE -ne 0) { throw 'Installed application smoke failed' }
} finally {
  if ($installed -or (Test-Path $exe)) {
    $process = Start-Process msiexec.exe -ArgumentList @('/x', "`"$msi`"", '/qn', '/norestart', '/L*v', "`"$uninstallLog`"") -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "MSI uninstall exited $($process.ExitCode)" }
    if (Test-Path $exe) { throw 'Executable remains after uninstall' }
  }
}
@{ install = 'PASS'; installedIdentity = 'PASS'; isolatedStartupReopenShutdown = 'PASS'; uninstall = 'PASS'; scope = 'Disposable Windows CI runner; not retained-wallet device acceptance or publisher signing.' } | ConvertTo-Json | Set-Content (Join-Path $evidence.FullName 'result.json')

# Installs the app `pnpm build --win` made, starts it, closes it and removes it; any step that does not happen fails.
# For a machine that is thrown away (.github/workflows/windows-package.yml): it uses the member's own places.
$ErrorActionPreference = 'Stop'
$name = 'AICompanyBuilder'
if (-not $env:CI) { throw 'only for a CI machine' }

function Wait-For([string]$what, [int]$seconds, [scriptblock]$check) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    $found = & $check
    if ($found) { return $found }
    Start-Sleep -Milliseconds 500
  }
  throw "did not happen within $seconds s: $what"
}
function Running { @(Get-Process -Name $name -ErrorAction SilentlyContinue) }
function Entry {
  Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like "$name*" } | Select-Object -First 1
}

$setup = @(Get-ChildItem dist -Filter "$name*Setup*.exe")
if ($setup.Count -ne 1) { throw "one installer expected, $($setup.Count) found" }
"installer: $($setup[0].Name), $([int]($setup[0].Length / 1MB)) MB"

$installer = Start-Process $setup[0].FullName -ArgumentList '/S' -PassThru
if (-not $installer.WaitForExit(300000)) { throw 'the installer did not end' }
if ($installer.ExitCode -ne 0) { throw "the installer ended with $($installer.ExitCode)" }
$entry = Wait-For 'listed among the installed apps' 30 { Entry }
$uninstaller = [regex]::Match($entry.UninstallString, '^"([^"]+)"').Groups[1].Value
$folder = Split-Path $uninstaller
$exe = Join-Path $folder "$name.exe"
"installed: version $($entry.DisplayVersion) in $folder"

# The git and the Claude Code it carries or looks for are other checks'; that the bundled git is there and runs is this one's.
$git = Join-Path $folder 'resources\app.asar.unpacked\node_modules\dugite\git\cmd\git.exe'
"bundled git: $(& $git --version)"
if ($LASTEXITCODE -ne 0) { throw 'the bundled git does not run' }

$started = Get-Date
Start-Process $exe
$window = Wait-For 'a window' 90 { Running | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
"window after $([int]((Get-Date) - $started).TotalSeconds) s: '$($window.MainWindowTitle)', $((Running).Count) processes"
Start-Sleep 10
if ($window.HasExited) { throw 'the app ended by itself' }

[void]$window.CloseMainWindow()
[void](Wait-For 'every process of the app ended after its window was closed' 60 { (Running).Count -eq 0 })
'closed: no process left'

Start-Process $uninstaller -ArgumentList '/S'
[void](Wait-For 'the app''s folder and its entry gone' 120 { -not (Test-Path $exe) -and -not (Entry) })
"removed; left in the app's folder: $(@(Get-ChildItem $folder -Recurse -ErrorAction SilentlyContinue).Count) files"
"the member's own data stays: $(Test-Path (Join-Path $env:APPDATA $name))"

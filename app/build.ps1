# Builds the Windows installer into C:\Seraph\release. Needs C:\Seraph\build\eb (npm: electron-builder)
# and C:\Seraph\build\electron-dist (Electron).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot          # C:\Seraph\src
$build = 'C:\Seraph\build'
$stage = "$build\stage"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item "$PSScriptRoot\electron\*" $stage -Recurse -Force
$logo = 'data:image/png;base64,' + [Convert]::ToBase64String([IO.File]::ReadAllBytes("$root\ref\public\logo.png"))
$html = [IO.File]::ReadAllText("$PSScriptRoot\index.html", [Text.Encoding]::UTF8).Replace('__LOGO__', $logo)
[IO.File]::WriteAllText("$stage\index.html", $html, (New-Object Text.UTF8Encoding $false))
& "$PSScriptRoot\icon.ps1" -Png "$root\ref\public\logo.png" -Ico "$build\icon.ico"
Copy-Item "$build\icon.ico" "$stage\icon.ico"
if ($args -contains '-StageOnly') { "staged $stage"; return }
Copy-Item "$PSScriptRoot\afterpack.js" "$stage\" -Force
Push-Location $stage          # the icon hook must be inside the current folder
& node "$build\eb\node_modules\electron-builder\cli.js" --win nsis --x64 --publish never
Pop-Location
if ($LASTEXITCODE) { throw "electron-builder failed ($LASTEXITCODE)" }
New-Item -ItemType Directory -Force C:\Seraph\release | Out-Null
Copy-Item "$build\dist\AngelHostingAI-Setup.exe" C:\Seraph\release\ -Force
"built C:\Seraph\release\AngelHostingAI-Setup.exe"

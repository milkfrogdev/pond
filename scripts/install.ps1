#Requires -Version 5.1
<#
.SYNOPSIS
  Install Pond CLI & local relay on Windows (%LOCALAPPDATA%\Pond).
.EXAMPLE
  irm https://raw.githubusercontent.com/whiteboxlab/pond/main/scripts/install.ps1 | iex
.EXAMPLE
  .\scripts\install.ps1 -LocalBinary .\cli\target\release\pond.exe
#>
param(
  [string]$Version = "latest",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Pond"),
  [string]$LocalBinary = "",
  [string]$Repo = "whiteboxlab/pond"
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$TargetExe = Join-Path $InstallDir "pond.exe"

if ($LocalBinary) {
  $src = (Resolve-Path $LocalBinary).Path
  Write-Host "Installing Pond from local binary: $src"
  if ([string]::Equals($src, $TargetExe, [StringComparison]::OrdinalIgnoreCase)) {
    Write-Host "Binary already in target location; skipping copy."
  } else {
    Copy-Item -Force $src $TargetExe
  }
} else {
  $baseUrl = if ($Version -eq "latest") {
    "https://github.com/$Repo/releases/latest/download"
  } else {
    "https://github.com/$Repo/releases/download/$Version"
  }
  $exeUrl = "$baseUrl/pond-windows-x64.exe"
  $sumUrl = "$baseUrl/SHA256SUMS.txt"
  $tmpExe = Join-Path $env:TEMP "pond-windows-x64.exe"
  $tmpSum = Join-Path $env:TEMP "pond-SHA256SUMS.txt"

  Write-Host "Downloading $exeUrl ..."
  Invoke-WebRequest -Uri $exeUrl -OutFile $tmpExe -UseBasicParsing

  try {
    Invoke-WebRequest -Uri $sumUrl -OutFile $tmpSum -UseBasicParsing
    $expectedLine = Get-Content $tmpSum | Where-Object { $_ -match "pond-windows-x64\.exe$" } | Select-Object -First 1
    if ($expectedLine) {
      $expectedHash = ($expectedLine -split "\s+")[0].ToLower()
      $actualHash = (Get-FileHash -Algorithm SHA256 $tmpExe).Hash.ToLower()
      if ($actualHash -ne $expectedHash) {
        throw "SHA256 mismatch! Expected $expectedHash, got $actualHash"
      }
      Write-Host "SHA256 verified: $actualHash"
    }
  } catch {
    Write-Warning "Could not verify SHA256SUMS.txt: $($_.Exception.Message)"
  } finally {
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpSum
  }

  Move-Item -Force $tmpExe $TargetExe
}

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$entries = @()
if ($userPath) { $entries = $userPath -split ";" | Where-Object { $_ } }
if ($entries -notcontains $InstallDir) {
  $newPath = (@($entries) + $InstallDir) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  $env:Path = "$env:Path;$InstallDir"
  Write-Host "Added $InstallDir to user PATH."
}

Write-Host ""
Write-Host "Installed: $TargetExe"
Write-Host "Next steps:"
Write-Host "  1. Load the Pond browser extension (unzip pond-extension-*.zip via chrome://extensions)."
Write-Host "  2. Run: pond install --agent antigravity codex"
Write-Host "  3. Run: pond pair"
Write-Host "  4. Verify everything: pond doctor"

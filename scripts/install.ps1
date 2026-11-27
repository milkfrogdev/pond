#Requires -Version 5.1
<#
.SYNOPSIS
  Zero-dependency Windows installer for Pond CLI, local relay, and Chrome/Edge extension.
.EXAMPLE
  irm https://raw.githubusercontent.com/whiteboxlab/pond/main/scripts/install.ps1 | iex
.EXAMPLE
  .\scripts\install.ps1 -LocalBinary .\cli\target\release\pond.exe -LocalExtensionZip .\release\pond-extension-store.zip
#>
param(
  [string]$Version = "latest",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Pond"),
  [string]$LocalBinary = "",
  [string]$LocalExtensionZip = "",
  [string]$BaseUrl = "",
  [string]$Proxy = "",
  [string]$Repo = "whiteboxlab/pond",
  [switch]$SkipExtension,
  [switch]$SkipPath
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$TargetExe = Join-Path $InstallDir "pond.exe"
$ExtDir = Join-Path $InstallDir "extension"

function Invoke-PondDownload {
  param([string]$Uri, [string]$OutFile)
  $params = @{ Uri = $Uri; OutFile = $OutFile; UseBasicParsing = $true }
  if ($Proxy) { $params["Proxy"] = $Proxy }
  Invoke-WebRequest @params
}

$resolvedBaseUrl = if ($BaseUrl) {
  $BaseUrl.TrimEnd("/")
} elseif ($Version -eq "latest") {
  "https://github.com/$Repo/releases/latest/download"
} else {
  "https://github.com/$Repo/releases/download/$Version"
}

$shaMap = @{}
if (-not $LocalBinary -or (-not $SkipExtension -and -not $LocalExtensionZip)) {
  $tmpSum = Join-Path $env:TEMP ("pond-SHA256SUMS-" + [guid]::NewGuid().ToString("N") + ".txt")
  try {
    Invoke-PondDownload -Uri "$resolvedBaseUrl/SHA256SUMS.txt" -OutFile $tmpSum
    foreach ($line in (Get-Content $tmpSum)) {
      if ($line -match "^([0-9a-fA-F]{64})\s+(.+)$") {
        $shaMap[$Matches[2].Trim()] = $Matches[1].ToLower()
      }
    }
  } catch {
    Write-Warning "Could not fetch SHA256SUMS.txt: $($_.Exception.Message)"
  } finally {
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpSum
  }
}

function Assert-Sha256IfKnown {
  param([string]$FilePath, [string]$AssetName)
  if (-not $shaMap.ContainsKey($AssetName)) { return }
  $expected = $shaMap[$AssetName]
  $actual = (Get-FileHash -Algorithm SHA256 $FilePath).Hash.ToLower()
  if ($actual -ne $expected) {
    throw "SHA256 mismatch for $AssetName! Expected $expected, got $actual"
  }
  Write-Host "SHA256 verified ($AssetName): $actual"
}

if ($LocalBinary) {
  $src = (Resolve-Path $LocalBinary).Path
  Write-Host "Installing Pond CLI from local binary: $src"
  if ([string]::Equals($src, $TargetExe, [StringComparison]::OrdinalIgnoreCase)) {
    Write-Host "Binary already in target location; skipping copy."
  } else {
    Copy-Item -Force $src $TargetExe
  }
} else {
  $tmpExe = Join-Path $env:TEMP ("pond-windows-x64-" + [guid]::NewGuid().ToString("N") + ".exe")
  try {
    Write-Host "Downloading $resolvedBaseUrl/pond-windows-x64.exe ..."
    Invoke-PondDownload -Uri "$resolvedBaseUrl/pond-windows-x64.exe" -OutFile $tmpExe
    Assert-Sha256IfKnown -FilePath $tmpExe -AssetName "pond-windows-x64.exe"
    Move-Item -Force $tmpExe $TargetExe
  } finally {
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpExe
  }
}

if (-not $SkipExtension) {
  $zipToExtract = ""
  $cleanupZip = $false
  if ($LocalExtensionZip) {
    $zipToExtract = (Resolve-Path $LocalExtensionZip).Path
  } else {
    $zipToExtract = Join-Path $env:TEMP ("pond-extension-" + [guid]::NewGuid().ToString("N") + ".zip")
    $cleanupZip = $true
    Write-Host "Downloading $resolvedBaseUrl/pond-extension.zip ..."
    Invoke-PondDownload -Uri "$resolvedBaseUrl/pond-extension.zip" -OutFile $zipToExtract
    Assert-Sha256IfKnown -FilePath $zipToExtract -AssetName "pond-extension.zip"
  }

  try {
    if (Test-Path $ExtDir) {
      Remove-Item -Recurse -Force $ExtDir
    }
    New-Item -ItemType Directory -Force -Path $ExtDir | Out-Null
    Expand-Archive -Path $zipToExtract -DestinationPath $ExtDir -Force
    Write-Host "Extracted browser extension to: $ExtDir"
  } finally {
    if ($cleanupZip) {
      Remove-Item -Force -ErrorAction SilentlyContinue $zipToExtract
    }
  }
}

if (-not $SkipPath) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $entries = @()
  if ($userPath) { $entries = $userPath -split ";" | Where-Object { $_ } }
  if ($entries -notcontains $InstallDir) {
    $newPath = (@($entries) + $InstallDir) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    $env:Path = "$env:Path;$InstallDir"
    Write-Host "Added $InstallDir to user PATH."
  }
}

Write-Host ""
Write-Host "Pond installed successfully (zero runtime dependencies)."
Write-Host "  CLI binary      : $TargetExe"
if (-not $SkipExtension) {
  Write-Host "  Extension folder: $ExtDir"
}
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Open chrome://extensions (or edge://extensions), enable Developer mode, click 'Load unpacked', and select:"
Write-Host "     $ExtDir"
Write-Host "  2. Configure AI client(s) & start background relay:"
Write-Host "     pond install --agent antigravity codex   (or: pond install --print-mcp for WorkBuddy / Cline / Windsurf)"
Write-Host "  3. Generate pairing code and paste into Pond extension popup:"
Write-Host "     pond pair"
Write-Host "  4. Verify everything:"
Write-Host "     pond doctor"

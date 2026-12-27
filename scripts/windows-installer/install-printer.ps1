param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https://scaprin\.com/downloads/scaprin-print-[0-9]+\.[0-9]+\.[0-9]+-windows-x64\.zip$')]
    [string]$ArchiveUrl,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-f0-9]{64}$')]
    [string]$ExpectedHash,
    [Parameter(Mandatory = $true)]
    [string]$PackagePath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$staging = Join-Path (Split-Path $PackagePath -Parent) ([guid]::NewGuid().ToString('N'))

function Test-InstalledPackage {
    $marker = Join-Path $PackagePath '.archive-sha256'
    return (Test-Path -LiteralPath (Join-Path $PackagePath 'Scaprin Print.exe') -PathType Leaf) -and
        (Test-Path -LiteralPath $marker -PathType Leaf) -and
        ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $ExpectedHash)
}

try {
    if (Test-InstalledPackage) {
        Write-Output 'Scaprin Print is already installed.'
        exit 0
    }

    New-Item -ItemType Directory -Path $staging -Force | Out-Null
    $archive = Join-Path $staging 'scaprin-print.zip'
    Write-Output 'Downloading Scaprin Print. Keep this window open.'
    Invoke-WebRequest -UseBasicParsing -Uri $ArchiveUrl -OutFile $archive -TimeoutSec 600 -MaximumRedirection 0
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $ExpectedHash) {
        throw 'The download did not match this installer. Download a fresh setup file from scaprin.com.'
    }

    Write-Output 'Installing Scaprin Print.'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $staging)
    $app = Join-Path $staging 'Scaprin Print'
    if (!(Test-Path -LiteralPath (Join-Path $app 'Scaprin Print.exe') -PathType Leaf)) {
        throw 'The package did not contain Scaprin Print.exe.'
    }
    Set-Content -LiteralPath (Join-Path $app '.archive-sha256') -Value $ExpectedHash -Encoding ASCII

    try {
        [System.IO.Directory]::Move($app, $PackagePath)
    } catch {
        if (!(Test-InstalledPackage)) { throw }
    }
    Write-Output 'Scaprin Print is ready.'
} catch {
    Write-Output $_.Exception.Message
    exit 1
} finally {
    if (Test-Path -LiteralPath $staging) {
        Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
    }
}
exit 0

param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https://scaprin\.com/downloads/scaprin-print-[0-9]+\.[0-9]+\.[0-9]+-offline-x64\.exe$')]
    [string]$InstallerUrl,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-f0-9]{64}$')]
    [string]$ExpectedHash
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$target = Join-Path ([System.IO.Path]::GetTempPath()) ("Scaprin-Print-" + [guid]::NewGuid().ToString('N') + ".exe")
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri $InstallerUrl -OutFile $target -TimeoutSec 600 -MaximumRedirection 0
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $ExpectedHash) {
        throw 'The download did not match this installer. Get a new copy from scaprin.com.'
    }
    $result = Start-Process -FilePath $target -PassThru
    $result.WaitForExit()
    if ($result.ExitCode -ne 0) { throw 'Scaprin Print setup did not finish.' }
} catch {
    Write-Output $_.Exception.Message
    exit 1
} finally {
    Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
}

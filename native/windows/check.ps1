param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$PublisherSha256
)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $Root 'MailMcp.exe'
$signature = Get-AuthenticodeSignature -LiteralPath $exe
if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') { throw 'SIGNATURE_REJECTED' }
$digest = [Security.Cryptography.SHA256]::Create()
try {
    $hash = $digest.ComputeHash($signature.SignerCertificate.RawData)
    if ([BitConverter]::ToString($hash).Replace('-', '') -ne $PublisherSha256) { throw 'PUBLISHER_REJECTED' }
} finally {
    $digest.Dispose()
}
& $exe --verify
if ($LASTEXITCODE -ne 0) { throw 'PAYLOAD_REJECTED' }

param(
    [Parameter(Mandatory)][string]$Out,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$NodeSha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$PublisherSha256
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application).Source
if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne $NodeSha256) { throw 'NODE_REJECTED' }
if ($env:NODE_OPTIONS -or $env:NODE_PATH) { throw 'NODE_ENV_REJECTED' }
$Out = [IO.Path]::GetFullPath($Out)
$root = & $node "$PSScriptRoot\package.mjs" $Out $NodeSha256 $PublisherSha256
if ($LASTEXITCODE -ne 0) { throw 'STAGE_FAILED' }
& "$PSScriptRoot\compile.ps1" -Out $Out -Root $root
Write-Output $root

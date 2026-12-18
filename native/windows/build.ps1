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
foreach ($test in 'windows-session', 'windows-native') {
    & cl.exe /nologo /std:c++20 /EHsc /utf-8 /MT /W4 /UNDEBUG "/Fo$Out\$test.obj" "/Fe$Out\$test.exe" "$PSScriptRoot\..\..\test\$test.cpp" /link windowsapp.lib crypt32.lib advapi32.lib credui.lib ole32.lib
    if ($LASTEXITCODE -ne 0) { throw 'TEST_BUILD_FAILED' }
    & "$Out\$test.exe"
    if ($LASTEXITCODE -ne 0) { throw 'TEST_FAILED' }
}
& cl.exe /nologo /std:c++20 /EHsc /utf-8 /MT /O2 /guard:cf /W4 "/I$Out" "/Fo$Out\launcher.obj" "/Fe$root\MailMcp.exe" "$PSScriptRoot\launcher.cpp" /link /DEPENDENTLOADFLAG:0x800 /DYNAMICBASE /NXCOMPAT /GUARD:CF windowsapp.lib wintrust.lib crypt32.lib bcrypt.lib advapi32.lib credui.lib shell32.lib user32.lib ole32.lib uuid.lib
if ($LASTEXITCODE -ne 0) { throw 'BUILD_FAILED' }
Write-Output $root

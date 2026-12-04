$ErrorActionPreference = 'Stop'

$guidePath = Join-Path $PSScriptRoot '../docs/operations/production-database.md'
$guide = Get-Content -LiteralPath $guidePath -Raw
$match = [regex]::Match(
  $guide,
  '## 4\. The guard function[\s\S]*?```powershell\r?\n(?<code>[\s\S]*?)\r?\n```'
)
if (-not $match.Success) { throw 'The documented production guard was not found.' }
Invoke-Expression $match.Groups['code'].Value

function Assert-ProductionTarget { param([string]$Variant) }
$script:cliCalls = 0
function pnpm { $script:cliCalls++ }

function Assert-RefusedBeforeCli([string]$ExpectedMessage) {
  try {
    Invoke-ProductionDatabaseStep history-load '--confirm-production'
    throw 'The guard unexpectedly allowed a history load.'
  } catch {
    if ($_.Exception.Message -ne $ExpectedMessage) { throw }
  }
  if ($script:cliCalls -ne 0) { throw 'The history CLI ran before backup verification.' }
}

function pg_dump { $global:LASTEXITCODE = 1 }
Assert-RefusedBeforeCli 'Backup failed.'

function pg_dump { $global:LASTEXITCODE = 0 }
function pg_restore { $global:LASTEXITCODE = 1 }
Assert-RefusedBeforeCli 'Archive verification failed.'

'History backup guard refusal tests passed.'

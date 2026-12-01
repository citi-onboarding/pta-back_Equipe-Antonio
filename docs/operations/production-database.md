# Production database operations

## Prepare the target

Use the released `main` commit. Record its SHA and obtain the rollout owner's approval for the project reference and region. The current `Distrilux-prod` project is in `us-west-2`; ADR-0005 specifies `us-east-1`. Record the approved target before a production write. Keep the staging project separate. Before provisioning accounts or loading ERP data, confirm the decision for the selected region under [the international transfer record](../privacy/international-data-transfer.md).

Check project capacity in Antonio's authorized organization before creating a project. If the rollout uses the Free plan, check that staging leaves room for a separate project. For a new target, create the project with the approved name and region, disable the Data API and enable Enforce SSL in Database Settings. Verify both settings again on an existing target. In Connect, select **Session pooler** on port 5432. Confirm the project reference in the pooler login, because its hostname can be shared. Retrieve the public CA from Database Settings and compare it with the approved certificate in the repository.

Store `DATABASE_URL`, `ERP_API_URL`, and `ERP_API_KEY` in the operator's private configuration. Run with `NODE_ENV=production` and `TRUST_PROXY_HOPS=0` for the direct operator CLI. For the Node CLI, set `sslmode=verify-full` and point `sslrootcert` at the URL-encoded absolute path to the approved CA on the operator's machine, following ADR-0011. For Prisma Migrate, use a private copy of the same target URL with `sslmode=require`, `sslaccept=strict`, and `sslcert` set to the URL-encoded absolute path of that CA. Before rollout, run `pnpm exec prisma migrate status` with this configuration and distinguish an unapplied migration from a connection or certificate error. Load the Prisma variant into `DATABASE_URL` for the migration step and the Node variant for provisioning and synchronization. The Railway runtime uses the CA at `/app/certs/supabase-root-2021.crt`. Verify the exact release configuration before any later API deployment.

Configure native PostgreSQL tools with private `PGHOST`, `PGPORT=5432`, `PGDATABASE`, `PGUSER`, `PGSSLMODE=verify-full`, `PGSSLROOTCERT`, and `PGPASSFILE` pointing to a private password file. Use the session pooler details for the approved project. Check that both the native connection and Node configuration identify the same host, port, database and pooler user. Never put credentials in command arguments, terminal output or the PR.

## Back up before each write

Use PowerShell on the operator's machine. Create a private `secrets/` directory outside shared or synchronized storage. On Windows restrict that directory to the authorized operator before putting files in it. On Unix use owner-only permissions. Use a matching PostgreSQL client and keep this shell's destination configuration fixed during the rollout.

Set the two values below from the approved target. Validate the target and connection before invoking the guarded write function. A failed backup stops the write. Run the same checks on a disposable local database first.

```powershell
$ApprovedPoolerHost = '<session pooler>'
$ApprovedProjectRef = '<approved project ref>'

function Invoke-ProductionDatabaseStep {
  param(
    [ValidateSet('migrate', 'provision', 'sync')][string]$Step,
    [string]$Confirmation
  )
  if ($Confirmation -cne '--confirm-production') {
    throw 'Production requires --confirm-production.'
  }
  if ($env:NODE_ENV -ne 'production' -or $env:PGSSLMODE -ne 'verify-full' -or
      $env:PGHOST -ne $ApprovedPoolerHost -or $env:PGPORT -ne '5432' -or
      $env:PGUSER -ne "postgres.$ApprovedProjectRef" -or
      $env:PGHOSTADDR -or $env:PGSERVICE -or
      [string]::IsNullOrWhiteSpace($env:PGDATABASE)) {
    throw 'Verify the native connection target before proceeding.'
  }
  # Load the appropriate private DATABASE_URL variant before calling the function.
  $target = [Uri]$env:DATABASE_URL
  if ($target.Scheme -ne 'postgresql' -or $target.Host -ne $env:PGHOST -or
      $target.Port -ne 5432 -or
      [Uri]::UnescapeDataString($target.AbsolutePath.TrimStart('/')) -cne $env:PGDATABASE -or
      [Uri]::UnescapeDataString(($target.UserInfo -split ':', 2)[0]) -cne $env:PGUSER) {
    throw 'The selected client and native connection targets must match.'
  }
  $parameters = @{}
  foreach ($entry in ($target.Query.TrimStart('?') -split '&')) {
    $key, $value = $entry -split '=', 2
    if (-not $key -or -not $value -or $parameters.ContainsKey($key)) {
      throw 'Invalid or repeated connection option.'
    }
    $parameters[$key] = [Uri]::UnescapeDataString($value)
  }
  if ($Step -eq 'migrate') {
    $certificate = $parameters['sslcert']
    $verified = $parameters.Count -eq 3 -and
      $parameters['sslmode'] -ceq 'require' -and $parameters['sslaccept'] -ceq 'strict'
  } else {
    $certificate = $parameters['sslrootcert']
    $verified = $parameters.Count -eq 2 -and $parameters['sslmode'] -ceq 'verify-full'
  }
  if (-not $verified -or -not $certificate -or -not $env:PGSSLROOTCERT -or
      $certificate -cne $env:PGSSLROOTCERT -or
      -not (Test-Path -LiteralPath $certificate -PathType Leaf)) {
    throw 'Verify the client TLS options and use the same absolute CA path as PGSSLROOTCERT.'
  }
  $backup = Join-Path 'secrets' ("{0}-{1}.dump" -f $Step, [Guid]::NewGuid())
  pg_dump --format=custom --schema=public --file=$backup
  if ($LASTEXITCODE -ne 0) { throw 'Backup failed.' }
  pg_restore --list $backup | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Archive verification failed.' }

  switch ($Step) {
    'migrate' { pnpm db:migrate:deploy }
    'provision' { pnpm users:provision secrets/users.csv --confirm-production }
    'sync' { pnpm sync:erp }
  }
  if ($LASTEXITCODE -ne 0) { throw 'Database step failed. Review the safe diagnostic before retrying.' }
}
```

## Apply migrations and provision accounts

Load the Prisma migration configuration first. Run `Invoke-ProductionDatabaseStep migrate '--confirm-production'` and check the completed migration identifiers against the release. At the planned baseline there were 14. Use the release contents as the source of truth. Use the verified native connection and compare the applied names with the directories in `prisma/migrations/`.

```sql
SELECT migration_name
FROM public._prisma_migrations
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
ORDER BY migration_name;
```

Before provisioning or synchronizing, use the verified database connection to check privately for all test emails defined in `prisma/seed-users.ts`. Count matches case-insensitively. Stop if the count is above zero and have Antonio resolve the unexpected accounts before retrying. Record only the count.

Load the Node CLI configuration. Prepare `secrets/users.csv` privately from the approved DistriLux spreadsheets in `analysis/data/` with the columns `email,role,seller_code`. Have Antonio complete any missing email or role before running the command. Use verified email addresses and exact ERP seller codes. Only SELLER rows have a seller code. Run `Invoke-ProductionDatabaseStep provision '--confirm-production'`. Compare the approved CSV with the database privately, including role and seller code. Report only totals and the number of mismatches and forbidden test accounts. Sign-in and seller isolation are checked with the existing application flow.

The command publishes a new private credential CSV under `secrets/`. Read the credential CSV as text with the authorized local editor. Deliver each password privately to its owner and remove the file after delivery. On Windows the CLI verifies the credential file's ACL before writing plaintext.

After an error or interruption, check for `provisioned-*.csv.pending` in `secrets/` before rerunning, including when the process produced no final diagnostic. If the command reports a pending credential file or you find one, stop provisioning and reconcile that file against the same database privately. Compare each file credential with the stored hash using the existing password verifier. Deliver only verified credentials for committed accounts. If the transaction is known to have rolled back, remove the pending artifact before retrying. If both names exist, verify the published file before removing the pending name. Never rotate existing accounts automatically to recover a failed delivery.

## Run the initial ERP synchronization

Coordinate one real-key window with Antonio across environments. Check all environments and scheduled triggers that use the same key. Wait while any round is active or its cooldown has not expired. If ownership or cooldown is uncertain, postpone the command until Antonio verifies the quiet window. Run `Invoke-ProductionDatabaseStep sync '--confirm-production'`. Inspect the result and the corresponding safe `sync_runs` records. A zero exit code alone does not establish completion. Wait for an active lease or cooldown to clear. After an interrupted run, take a fresh backup via the guard before another attempt. For errors, resolve the cause first. Follow [Operating the ERP synchronization](../erp-sync-operations.md).

Use the verified native connection to check the latest ERP run and the four table totals. Compare the completed run with the time of this rollout. If the ERP listing changes during the run, reconcile the totals during the quiet window or against the ERP owner's baseline.

```sql
SELECT id, result, started_at, ended_at, customers_saved, products_saved, receivables_saved
FROM public.sync_runs
WHERE kind = 'erp_sync'
ORDER BY started_at DESC, id DESC
LIMIT 1;

SELECT
  (SELECT count(*) FROM public.customers) AS customers,
  (SELECT count(*) FROM public.products) AS products,
  (SELECT count(*) FROM public.receivables) AS receivables,
  (SELECT count(*) FROM public.customer_seller_changes) AS seller_changes;
```

Report the observed completion and aggregate counts. Keep the keys, connection strings and personal data out of the evidence.

## Rehearse restoration

Run the flow on a clean disposable local PostgreSQL instance using synthetic accounts. Exercise the confirmation and failed-backup paths with synthetic targets. Coordinate the one approved real ERP invocation separately. Use synthetic ERP responses for failure and retry rehearsal.

Restore only the synthetic pre-sync backup in this rehearsal. Start a fresh PostgreSQL 17 Docker container on the local Docker engine with no published ports, no network and no mounted volumes. Give it a unique name beginning with `s201-restore-`, configure a disposable password and wait for the final server to start. Copy the synthetic archive into the container at `/tmp/s201-pre-sync.dump`.

Inside that container, create a fresh database named `s201_restore`. Run the restore through the container's Unix socket so the operator shell's production PostgreSQL variables cannot select the target.

```powershell
# Set this to the unique name of the container created for this rehearsal.
$RestoreContainer = '<s201-restore-container>'
if ($RestoreContainer -notmatch '^s201-restore-[a-f0-9]{32}$') { throw 'Unexpected restore container name.' }
$network = docker inspect --format '{{.HostConfig.NetworkMode}}' $RestoreContainer
if ($LASTEXITCODE -ne 0 -or $network -ne 'none') { throw 'Verify the isolated restore container.' }

docker exec $RestoreContainer env -i PATH=/usr/local/bin:/usr/bin:/bin createdb --host=/var/run/postgresql --username=postgres s201_restore
if ($LASTEXITCODE -ne 0) { throw 'Creating the disposable database failed.' }
docker exec $RestoreContainer env -i PATH=/usr/local/bin:/usr/bin:/bin pg_restore --host=/var/run/postgresql --username=postgres --dbname=s201_restore --clean --if-exists --exit-on-error --no-owner --no-privileges /tmp/s201-pre-sync.dump
if ($LASTEXITCODE -ne 0) { throw 'Restoring the synthetic archive failed.' }
```

Compare the restored migration and user counts with the source checkpoint using that same container and socket. Keep production archives in the operator's private storage and obtain approval before restoring any real data locally.

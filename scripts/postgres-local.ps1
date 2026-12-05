[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet("init", "start", "stop", "status")]
  [string]$Action = "status"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$NexusRepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$NexusStateRoot = [IO.Path]::GetFullPath((Join-Path $NexusRepoRoot ".nexus-local"))
$NexusLocalRoot = [IO.Path]::GetFullPath((Join-Path $NexusStateRoot "postgres"))
$NexusDataDir = [IO.Path]::GetFullPath((Join-Path $NexusLocalRoot "data"))
$NexusMarkerPath = Join-Path $NexusLocalRoot "managed.json"
$NexusCredentialsPath = Join-Path $NexusLocalRoot "credentials.json"
$NexusLogPath = Join-Path $NexusLocalRoot "postgres.log"
$NexusEnvPath = Join-Path $NexusRepoRoot ".env"
$NexusPort = 55432
$NexusHost = "127.0.0.1"
$NexusDatabaseUser = "nexus"
$NexusDatabases = @("nexus", "nexus_test")
$NexusMarkerSignature = "nexus-local-postgres-v1"

function Assert-NotReparsePoint {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Description
  )
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "Refusing to use $Description because it is a symbolic link, junction, or other reparse point: $Path"
  }
}

function Assert-SafeManagedPath {
  $expectedPrefix = $NexusLocalRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
  if (-not $NexusDataDir.StartsWith($expectedPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to manage a PostgreSQL data directory outside $NexusLocalRoot."
  }
  Assert-NotReparsePoint -Path $NexusStateRoot -Description "the Kinlume local state directory"
  Assert-NotReparsePoint -Path $NexusLocalRoot -Description "the managed PostgreSQL directory"
  Assert-NotReparsePoint -Path $NexusDataDir -Description "the managed PostgreSQL data directory"
  Assert-NotReparsePoint -Path $NexusMarkerPath -Description "the managed PostgreSQL marker"
  Assert-NotReparsePoint -Path $NexusCredentialsPath -Description "the managed PostgreSQL credentials file"
  Assert-NotReparsePoint -Path $NexusLogPath -Description "the managed PostgreSQL log"
}

function Resolve-PostgresTools {
  param([string]$PreferredDirectory)
  $candidateDirectories = New-Object System.Collections.Generic.List[string]
  if ($PreferredDirectory) {
    $candidateDirectories.Add([IO.Path]::GetFullPath($PreferredDirectory))
  }
  if ($env:NEXUS_PG_BIN) {
    $candidateDirectories.Add([IO.Path]::GetFullPath($env:NEXUS_PG_BIN))
  }

  $initDbCommand = Get-Command "initdb.exe" -ErrorAction SilentlyContinue
  if ($initDbCommand -and $initDbCommand.Source) {
    $candidateDirectories.Add((Split-Path -Parent $initDbCommand.Source))
  }
  $postgresInstallRoot = Join-Path $env:ProgramFiles "PostgreSQL"
  if (Test-Path -LiteralPath $postgresInstallRoot -PathType Container) {
    $installedVersions = Get-ChildItem -LiteralPath $postgresInstallRoot -Directory |
      Where-Object { $_.Name -match '^\d+(?:\.\d+)?$' } |
      Sort-Object { [version]::Parse("$($_.Name).0") } -Descending
    foreach ($installedVersion in $installedVersions) {
      $candidateDirectories.Add((Join-Path $installedVersion.FullName "bin"))
    }
  }

  $required = @("initdb", "pg_ctl", "pg_isready", "psql", "createdb", "postgres")
  foreach ($directory in ($candidateDirectories | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) { continue }
    $resolved = @{}
    $complete = $true
    foreach ($tool in $required) {
      $path = Join-Path $directory "$tool.exe"
      if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        $complete = $false
        break
      }
      $resolved[$tool] = $path
    }
    if ($complete) {
      $versionOutput = (& $resolved["postgres"] --version) -join " "
      if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch "PostgreSQL\)\s+(\d+)") {
        throw "Unable to determine the PostgreSQL version in $directory."
      }
      $major = [int]$Matches[1]
      if ($major -lt 15) { throw "PostgreSQL 15 or newer is required; found $versionOutput." }
      return [pscustomobject]@{
        InitDb = $resolved["initdb"]
        PgCtl = $resolved["pg_ctl"]
        PgIsReady = $resolved["pg_isready"]
        Psql = $resolved["psql"]
        CreateDb = $resolved["createdb"]
        Postgres = $resolved["postgres"]
        Major = $major
        Version = $versionOutput
      }
    }
  }
  throw "PostgreSQL tools were not found. Install PostgreSQL 15+ or set NEXUS_PG_BIN to its bin directory."
}

function Test-PortInUse {
  param([int]$Port)
  $client = New-Object Net.Sockets.TcpClient
  try {
    $attempt = $client.BeginConnect($NexusHost, $Port, $null, $null)
    if (-not $attempt.AsyncWaitHandle.WaitOne(400, $false)) { return $false }
    $client.EndConnect($attempt)
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

function Protect-SecretFile {
  param([Parameter(Mandatory = $true)][string]$Path)
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    & icacls.exe $Path "/inheritance:r" "/grant:r" "${identity}:(F)" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "icacls returned exit code $LASTEXITCODE" }
  } catch {
    Write-Warning "Could not restrict ACLs on $Path. The file remains git-ignored; restrict it manually before using shared Windows accounts."
  }
}

function Write-Utf8File {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Content
  )
  $encoding = New-Object Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($Path, $Content, $encoding)
}

function New-HexPassword {
  $bytes = New-Object byte[] 32
  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $generator.GetBytes($bytes)
  } finally {
    $generator.Dispose()
  }
  return -join ($bytes | ForEach-Object { $_.ToString("x2") })
}

function New-Base64Secret {
  $bytes = New-Object byte[] 32
  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $generator.GetBytes($bytes)
  } finally {
    $generator.Dispose()
  }
  return [Convert]::ToBase64String($bytes)
}

function Read-ManagedMarker {
  if (-not (Test-Path -LiteralPath $NexusMarkerPath -PathType Leaf)) {
    throw "The repo-local PostgreSQL cluster is not initialized. Run 'npm run db:local:init'."
  }
  $marker = Get-Content -LiteralPath $NexusMarkerPath -Raw | ConvertFrom-Json
  if (
    $marker.signature -ne $NexusMarkerSignature -or
    [int]$marker.port -ne $NexusPort -or
    [string]$marker.host -ne $NexusHost
  ) {
    throw "The PostgreSQL marker is not recognized. Refusing to manage $NexusLocalRoot."
  }
  if (-not (Test-Path -LiteralPath (Join-Path $NexusDataDir "PG_VERSION") -PathType Leaf)) {
    throw "The managed marker exists, but the PostgreSQL data directory is incomplete. Inspect $NexusLocalRoot manually; this script never deletes or resets it."
  }
  return $marker
}

function Assert-CompatibleClusterVersion {
  param([Parameter(Mandatory = $true)]$Tools)
  $clusterMajor = [int](Get-Content -LiteralPath (Join-Path $NexusDataDir "PG_VERSION") -Raw).Trim()
  if ($clusterMajor -ne [int]$Tools.Major) {
    throw "The cluster uses PostgreSQL $clusterMajor, but the selected tools are PostgreSQL $($Tools.Major). Set NEXUS_PG_BIN to matching tools."
  }
}

function Assert-ManagedConfiguration {
  param([Parameter(Mandatory = $true)]$Tools)
  $expectedSettings = [ordered]@{
    listen_addresses = $NexusHost
    port = "$NexusPort"
    password_encryption = "scram-sha-256"
  }
  foreach ($setting in $expectedSettings.Keys) {
    $output = @(& $Tools.Postgres "-D" $NexusDataDir "-C" $setting 2>$null)
    if ($LASTEXITCODE -ne 0) {
      throw "Could not verify the managed PostgreSQL '$setting' setting. Refusing to start it."
    }
    $actual = (($output -join [Environment]::NewLine).Trim())
    if ($actual -ne $expectedSettings[$setting]) {
      throw "The managed PostgreSQL '$setting' setting is not the expected repo-local value. Refusing to start it."
    }
  }

  $hbaPath = Join-Path $NexusDataDir "pg_hba.conf"
  if (-not (Test-Path -LiteralPath $hbaPath -PathType Leaf)) {
    throw "The managed PostgreSQL host-authentication file is missing. Refusing to start it."
  }
  Assert-NotReparsePoint -Path $hbaPath -Description "the managed PostgreSQL host-authentication file"
  $hasIpv4LoopbackRule = $false
  foreach ($line in (Get-Content -LiteralPath $hbaPath)) {
    $activeLine = (($line -replace '#.*$', '').Trim())
    if (-not $activeLine) { continue }
    $parts = @($activeLine -split '\s+')
    if ($parts[0] -eq "local") {
      if ($parts.Count -lt 4 -or $parts[3] -ne "scram-sha-256") {
        throw "The managed PostgreSQL host-authentication file contains a non-SCRAM local rule. Refusing to start it."
      }
      continue
    }
    if ($parts[0] -notin @("host", "hostssl", "hostnossl") -or $parts.Count -lt 5) {
      throw "The managed PostgreSQL host-authentication file contains an unsupported active rule. Refusing to start it."
    }
    if ($parts[3] -notin @("127.0.0.1/32", "::1/128") -or $parts[4] -ne "scram-sha-256") {
      throw "The managed PostgreSQL host-authentication file contains a non-loopback or non-SCRAM host rule. Refusing to start it."
    }
    if ($parts[3] -eq "127.0.0.1/32") { $hasIpv4LoopbackRule = $true }
  }
  if (-not $hasIpv4LoopbackRule) {
    throw "The managed PostgreSQL host-authentication file has no IPv4 loopback rule. Refusing to start it."
  }
}

function Test-ManagedClusterRunning {
  param([Parameter(Mandatory = $true)]$Tools)
  & $Tools.PgCtl status "-D" $NexusDataDir *> $null
  return $LASTEXITCODE -eq 0
}

function Start-ManagedCluster {
  param([Parameter(Mandatory = $true)]$Tools)
  Read-ManagedMarker | Out-Null
  Assert-CompatibleClusterVersion -Tools $Tools
  Assert-ManagedConfiguration -Tools $Tools
  if (Test-ManagedClusterRunning -Tools $Tools) {
    & $Tools.PgIsReady "-h" $NexusHost "-p" "$NexusPort" "-d" "postgres" "-t" "5" *> $null
    if ($LASTEXITCODE -ne 0) { throw "The managed PostgreSQL process is running but is not ready on the expected loopback port." }
    Write-Host "Kinlume PostgreSQL is already running on ${NexusHost}:$NexusPort."
    return
  }
  if (Test-PortInUse -Port $NexusPort) {
    throw "Port $NexusPort is already in use by another process. Refusing to start the repo-local cluster."
  }
  & $Tools.PgCtl start "-D" $NexusDataDir "-l" $NexusLogPath "-w" "-t" "30"
  if ($LASTEXITCODE -ne 0) { throw "PostgreSQL failed to start. Inspect $NexusLogPath." }
  & $Tools.PgIsReady "-h" $NexusHost "-p" "$NexusPort" "-d" "postgres" "-t" "5" *> $null
  if ($LASTEXITCODE -ne 0) { throw "PostgreSQL started but did not become ready. Inspect $NexusLogPath." }
  Write-Host "Kinlume PostgreSQL started on ${NexusHost}:$NexusPort."
}

function Stop-ManagedCluster {
  param([Parameter(Mandatory = $true)]$Tools)
  Read-ManagedMarker | Out-Null
  Assert-CompatibleClusterVersion -Tools $Tools
  if (-not (Test-ManagedClusterRunning -Tools $Tools)) {
    Write-Host "Kinlume PostgreSQL is already stopped."
    return
  }
  & $Tools.PgCtl stop "-D" $NexusDataDir "-m" "fast" "-w" "-t" "30"
  if ($LASTEXITCODE -ne 0) { throw "PostgreSQL did not stop cleanly. Inspect $NexusLogPath." }
  Write-Host "Kinlume PostgreSQL stopped."
}

function Read-ManagedCredentials {
  if (-not (Test-Path -LiteralPath $NexusCredentialsPath -PathType Leaf)) {
    throw "Managed credentials are missing. Refusing to rotate credentials or modify the cluster automatically."
  }
  $credentials = Get-Content -LiteralPath $NexusCredentialsPath -Raw | ConvertFrom-Json
  if (
    $credentials.username -ne $NexusDatabaseUser -or
    [string]$credentials.password -notmatch '^[a-f0-9]{64}$'
  ) {
    throw "Managed credentials are invalid. Refusing to modify the cluster automatically."
  }
  return $credentials
}

function Use-DatabasePassword {
  param(
    [Parameter(Mandatory = $true)][string]$Password,
    [Parameter(Mandatory = $true)][scriptblock]$Operation
  )
  $priorPassword = [Environment]::GetEnvironmentVariable("PGPASSWORD", "Process")
  $priorTimeout = [Environment]::GetEnvironmentVariable("PGCONNECT_TIMEOUT", "Process")
  try {
    $env:PGPASSWORD = $Password
    $env:PGCONNECT_TIMEOUT = "5"
    & $Operation
  } finally {
    if ($null -eq $priorPassword) { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $priorPassword }
    if ($null -eq $priorTimeout) { Remove-Item Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue } else { $env:PGCONNECT_TIMEOUT = $priorTimeout }
  }
}

function Ensure-Database {
  param(
    [Parameter(Mandatory = $true)]$Tools,
    [Parameter(Mandatory = $true)][string]$Name
  )
  if ($NexusDatabases -notcontains $Name) { throw "Refusing to create an unmanaged database named '$Name'." }
  $query = "SELECT 1 FROM pg_database WHERE datname = '$Name'"
  $result = (& $Tools.Psql "-h" $NexusHost "-p" "$NexusPort" "-U" $NexusDatabaseUser "-d" "postgres" "-tA" "-v" "ON_ERROR_STOP=1" "-c" $query) -join ""
  if ($LASTEXITCODE -ne 0) { throw "Could not inspect database '$Name'." }
  if ($result.Trim() -eq "1") { return }
  & $Tools.CreateDb "-h" $NexusHost "-p" "$NexusPort" "-U" $NexusDatabaseUser "-O" $NexusDatabaseUser $Name
  if ($LASTEXITCODE -ne 0) { throw "Could not create database '$Name'." }
}

function Set-DotEnvValue {
  param(
    [Parameter(Mandatory = $true)]
    [AllowEmptyCollection()]
    [AllowEmptyString()]
    [System.Collections.Generic.List[string]]$Lines,
    [Parameter(Mandatory = $true)][string]$Key,
    [Parameter(Mandatory = $true)][string]$Value
  )
  $replacement = "$Key=`"$Value`""
  $pattern = "^\s*" + [regex]::Escape($Key) + "\s*="
  $found = $false
  for ($index = 0; $index -lt $Lines.Count; $index += 1) {
    if ($Lines[$index] -match $pattern) {
      $Lines[$index] = $replacement
      $found = $true
    }
  }
  if (-not $found) { [void]$Lines.Add($replacement) }
}

function Get-DotEnvValue {
  param(
    [Parameter(Mandatory = $true)][System.Collections.Generic.List[string]]$Lines,
    [Parameter(Mandatory = $true)][string]$Key
  )
  $pattern = "^\s*" + [regex]::Escape($Key) + "\s*=\s*(.*)$"
  foreach ($line in $Lines) {
    if ($line -match $pattern) {
      return ([string]$Matches[1]).Trim().Trim('"').Trim()
    }
  }
  return ""
}

function Update-LocalEnvironment {
  param([Parameter(Mandatory = $true)][string]$Password)
  Assert-NotReparsePoint -Path $NexusEnvPath -Description "the local environment file"
  if (-not (Test-Path -LiteralPath $NexusEnvPath -PathType Leaf)) {
    Write-Utf8File -Path $NexusEnvPath -Content ""
  }
  Assert-NotReparsePoint -Path $NexusEnvPath -Description "the local environment file"
  Protect-SecretFile -Path $NexusEnvPath
  $lines = New-Object "System.Collections.Generic.List[string]"
  foreach ($line in (Get-Content -LiteralPath $NexusEnvPath)) { [void]$lines.Add($line) }
  $baseUrl = "postgresql://${NexusDatabaseUser}:$Password@${NexusHost}:$NexusPort"
  Set-DotEnvValue -Lines $lines -Key "DATABASE_URL" -Value "$baseUrl/nexus?schema=public"
  Set-DotEnvValue -Lines $lines -Key "NEXUS_TEST_DATABASE_URL" -Value "$baseUrl/nexus_test?schema=public"
  $emailQueueKeyId = Get-DotEnvValue -Lines $lines -Key "EMAIL_QUEUE_KEY_ID"
  $emailQueueKey = Get-DotEnvValue -Lines $lines -Key "EMAIL_QUEUE_ENCRYPTION_KEY"
  if ([string]::IsNullOrWhiteSpace($emailQueueKeyId) -xor [string]::IsNullOrWhiteSpace($emailQueueKey)) {
    throw "EMAIL_QUEUE_KEY_ID and EMAIL_QUEUE_ENCRYPTION_KEY must either both be configured or both be absent."
  }
  if ([string]::IsNullOrWhiteSpace($emailQueueKeyId)) {
    $emailQueueKeyId = "local-$((New-HexPassword).Substring(0, 16))"
    $emailQueueKey = New-Base64Secret
    Set-DotEnvValue -Lines $lines -Key "EMAIL_QUEUE_KEY_ID" -Value $emailQueueKeyId
    Set-DotEnvValue -Lines $lines -Key "EMAIL_QUEUE_ENCRYPTION_KEY" -Value $emailQueueKey
    Set-DotEnvValue -Lines $lines -Key "EMAIL_QUEUE_DECRYPTION_KEYS" -Value "{}"
  }
  Write-Utf8File -Path $NexusEnvPath -Content (($lines -join [Environment]::NewLine) + [Environment]::NewLine)
  Protect-SecretFile -Path $NexusEnvPath
  Write-Host "Updated the repo-local database and email queue configuration in the git-ignored .env file."
}

function Initialize-ManagedCluster {
  param([Parameter(Mandatory = $true)]$Tools)
  Assert-SafeManagedPath

  if (Test-Path -LiteralPath $NexusMarkerPath -PathType Leaf) {
    Read-ManagedMarker | Out-Null
    Assert-CompatibleClusterVersion -Tools $Tools
    $credentials = Read-ManagedCredentials
    Protect-SecretFile -Path $NexusCredentialsPath
    Start-ManagedCluster -Tools $Tools
    Use-DatabasePassword -Password $credentials.password -Operation {
      foreach ($database in $NexusDatabases) { Ensure-Database -Tools $Tools -Name $database }
    }
    Update-LocalEnvironment -Password $credentials.password
    Write-Host "Kinlume PostgreSQL was already initialized; configuration was verified."
    return
  }

  if (Test-Path -LiteralPath $NexusLocalRoot -PathType Container) {
    $foreignEntries = @(Get-ChildItem -LiteralPath $NexusLocalRoot -Force)
    if ($foreignEntries.Count -gt 0) {
      throw "The unmarked directory $NexusLocalRoot is not empty. Refusing to overwrite or adopt it."
    }
  }
  if (Test-PortInUse -Port $NexusPort) {
    throw "Port $NexusPort is already in use. Refusing to initialize a cluster that could target another PostgreSQL server."
  }

  New-Item -ItemType Directory -Path $NexusLocalRoot -Force | Out-Null
  $password = New-HexPassword
  $marker = [ordered]@{
    signature = $NexusMarkerSignature
    port = $NexusPort
    host = $NexusHost
    createdAt = [DateTime]::UtcNow.ToString("o")
  }
  $credentials = [ordered]@{
    username = $NexusDatabaseUser
    password = $password
    postgresBin = Split-Path -Parent $Tools.Postgres
  }
  Write-Utf8File -Path $NexusMarkerPath -Content ($marker | ConvertTo-Json)
  New-Item -ItemType File -Path $NexusCredentialsPath -Force | Out-Null
  Protect-SecretFile -Path $NexusCredentialsPath
  Write-Utf8File -Path $NexusCredentialsPath -Content ($credentials | ConvertTo-Json)
  Protect-SecretFile -Path $NexusCredentialsPath

  $temporaryPasswordFile = [IO.Path]::GetTempFileName()
  try {
    Protect-SecretFile -Path $temporaryPasswordFile
    Write-Utf8File -Path $temporaryPasswordFile -Content $password
    & $Tools.InitDb "-D" $NexusDataDir "-U" $NexusDatabaseUser "--pwfile=$temporaryPasswordFile" "--auth-host=scram-sha-256" "--auth-local=scram-sha-256" "--encoding=UTF8"
    if ($LASTEXITCODE -ne 0) { throw "initdb failed. The managed directory was preserved for inspection and will not be reset automatically." }
  } finally {
    Remove-Item -LiteralPath $temporaryPasswordFile -Force -ErrorAction SilentlyContinue
  }

  $postgresConfig = Join-Path $NexusDataDir "postgresql.conf"
  $managedSettings = @"

# Kinlume repo-local development settings
listen_addresses = '$NexusHost'
port = $NexusPort
password_encryption = 'scram-sha-256'
"@
  [IO.File]::AppendAllText($postgresConfig, $managedSettings)

  Start-ManagedCluster -Tools $Tools
  Use-DatabasePassword -Password $password -Operation {
    foreach ($database in $NexusDatabases) { Ensure-Database -Tools $Tools -Name $database }
  }
  Update-LocalEnvironment -Password $password
  Write-Host "Kinlume PostgreSQL initialized. Run 'npm run db:deploy' next. For disposable demo data only, run 'npm run db:seed -- --confirm-demo-data'."
}

Assert-SafeManagedPath
$existingCredentials = $null
if (Test-Path -LiteralPath $NexusMarkerPath -PathType Leaf) {
  Read-ManagedMarker | Out-Null
  if (Test-Path -LiteralPath $NexusCredentialsPath -PathType Leaf) {
    $existingCredentials = Read-ManagedCredentials
  }
}
$preferredPostgresBin = if ($existingCredentials -and $existingCredentials.postgresBin) {
  [string]$existingCredentials.postgresBin
} else {
  $null
}
$tools = Resolve-PostgresTools -PreferredDirectory $preferredPostgresBin

switch ($Action) {
  "init" { Initialize-ManagedCluster -Tools $tools }
  "start" { Start-ManagedCluster -Tools $tools }
  "stop" { Stop-ManagedCluster -Tools $tools }
  "status" {
    if (-not (Test-Path -LiteralPath $NexusMarkerPath -PathType Leaf)) {
      Write-Host "Kinlume PostgreSQL is not initialized. Run 'npm run db:local:init'."
      exit 1
    }
    Read-ManagedMarker | Out-Null
    Assert-CompatibleClusterVersion -Tools $tools
    Assert-ManagedConfiguration -Tools $tools
    if (-not (Test-ManagedClusterRunning -Tools $tools)) {
      Write-Host "Kinlume PostgreSQL is initialized but stopped."
      exit 1
    }
    & $tools.PgIsReady "-h" $NexusHost "-p" "$NexusPort" "-d" "nexus" "-t" "5"
    if ($LASTEXITCODE -ne 0) { throw "The managed PostgreSQL process is running but is not ready." }
    Write-Host "Kinlume PostgreSQL is running and ready on ${NexusHost}:$NexusPort."
  }
}

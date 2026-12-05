[CmdletBinding()]
param(
  # Retained for command-line compatibility. Release verification is now
  # always database-backed and always passes through the shared exact guard.
  [switch]$RequireDatabaseTests
)

$ErrorActionPreference = "Stop"

function Assert-CommandSucceeded([string]$Step) {
  if ($LASTEXITCODE -ne 0) { throw "$Step failed with exit code $LASTEXITCODE. Verification stopped." }
}

$RepositoryRootCandidate = Join-Path -Path $PSScriptRoot -ChildPath ".."
$ResolvedRepositoryRoot = Resolve-Path -LiteralPath $RepositoryRootCandidate -ErrorAction Stop
if ($ResolvedRepositoryRoot.Provider.Name -ne "FileSystem") {
  throw "The Kinlume repository root must resolve through the filesystem provider."
}
$RepositoryRootItem = Get-Item -LiteralPath $ResolvedRepositoryRoot.ProviderPath -Force -ErrorAction Stop
if (-not $RepositoryRootItem.PSIsContainer) {
  throw "The Kinlume repository root is not a directory."
}
$RepositoryRoot = [System.IO.Path]::GetFullPath($RepositoryRootItem.FullName)
foreach ($RequiredRepositoryFile in @("package.json", "scripts/test-environment.mjs")) {
  if (-not (Test-Path -LiteralPath (Join-Path -Path $RepositoryRoot -ChildPath $RequiredRepositoryFile) -PathType Leaf)) {
    throw "The Kinlume verification script could not validate its repository root."
  }
}

Push-Location -LiteralPath $RepositoryRoot
try {
  Write-Host "Validating the schema through the guarded disposable database contract..."
  node scripts/test-environment.mjs validate
  Assert-CommandSucceeded "Guarded Prisma validation"

  Write-Host "Running lint..."
  npm run lint
  Assert-CommandSucceeded "Lint"

  Write-Host "Running strict type checks..."
  npm run typecheck
  Assert-CommandSucceeded "Type checking"

  Write-Host "Running deterministic unit/security and serial database integration lanes..."
  node scripts/test-environment.mjs test
  Assert-CommandSucceeded "Guarded full tests"

  Write-Host "Creating production build..."
  node scripts/test-environment.mjs build
  Assert-CommandSucceeded "Guarded production build"

  Write-Host "Kinlume verification completed successfully."
} finally {
  Pop-Location
}

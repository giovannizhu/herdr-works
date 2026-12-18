<#
.SYNOPSIS
    Install or upgrade the herdr-agy-resume Host Daemon for Agy Auto Resume on Windows.

.DESCRIPTION
    Downloads the Windows release archive (amd64 or arm64), verifies its SHA-256
    digest against SHA256SUMS, safely installs herdr-agy-resume.exe into
    $env:USERPROFILE\.local\bin (or -BinDir), and runs `herdr-agy-resume install --json`
    to register the Antigravity Stop Hook and Windows startup entry while
    preserving existing state.json.

    When downloading from a private GitHub repository, authenticated `gh` CLI
    fallback is used automatically while preserving SHA256SUMS verification.

.PARAMETER Version
    Release version to install (e.g. 0.1.0; optional leading "v" is stripped).
    Defaults to the newest stable herdr-agy-resume-v<x.y.z> release tag.

.PARAMETER Repo
    GitHub repository slug (default: $env:HERDR_AGY_RESUME_REPO or giovannizhu/herdr-works).

.PARAMETER FromSource
    Build herdr-agy-resume.exe locally from the agy-auto-resume\cli Go module.

.PARAMETER BinDir
    Target installation directory (default: $env:USERPROFILE\.local\bin).

.PARAMETER NoConfigure
    Install the binary only without running `herdr-agy-resume install --json`.

.EXAMPLE
    .\agy-auto-resume\install.ps1

.EXAMPLE
    .\agy-auto-resume\install.ps1 -Version 0.1.0 -BinDir "$env:USERPROFILE\bin"

.EXAMPLE
    .\agy-auto-resume\install.ps1 -FromSource
#>
[CmdletBinding()]
param(
    [string]$Version = "",
    [string]$Repo = "",
    [switch]$FromSource,
    [string]$BinDir = "",
    [switch]$NoConfigure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Ensure TLS 1.2 on Windows PowerShell 5.1.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Ignore on runtimes where ServicePointManager is managed automatically.
}

function Fail {
    param([Parameter(Mandatory = $true)][string]$Message)
    throw "herdr-agy-resume install: $Message"
}

function Resolve-TargetArch {
    try {
        $osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
        switch ($osArch) {
            "x64"   { return "amd64" }
            "arm64" { return "arm64" }
        }
    } catch {
        # Fallback to environment variables below.
    }

    $procArch = ""
    if ($env:PROCESSOR_ARCHITEW6432) {
        $procArch = $env:PROCESSOR_ARCHITEW6432
    } elseif ($env:PROCESSOR_ARCHITECTURE) {
        $procArch = $env:PROCESSOR_ARCHITECTURE
    }
    switch ($procArch.ToUpperInvariant()) {
        "AMD64" { return "amd64" }
        "ARM64" { return "arm64" }
        default { Fail "unsupported Windows architecture '$procArch'; only amd64 and arm64 are supported (use -FromSource if needed)" }
    }
}

function Test-GhAuthenticated {
    $ghCmd = Get-Command gh -ErrorAction SilentlyContinue
    if (-not $ghCmd) {
        return $false
    }
    try {
        & gh auth status 2>$null | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Get-HttpStatusCode {
    param($Exception)
    if ($null -eq $Exception) {
        return $null
    }
    try {
        if ($Exception.PSObject.Properties["Response"] -and $null -ne $Exception.Response) {
            $resp = $Exception.Response
            if ($resp.PSObject.Properties["StatusCode"] -and $null -ne $resp.StatusCode) {
                return [int]$resp.StatusCode
            }
        }
    } catch {
        # Ignore inspection errors.
    }
    if ($Exception.Message -match '\b(401|403|404)\b') {
        return [int]$Matches[1]
    }
    return $null
}

function Test-IsPrivateOrMissingHttpError {
    param($Exception)
    $code = Get-HttpStatusCode -Exception $Exception
    return ($code -in @(401, 403, 404))
}

function Select-NewestStableTag {
    param([string[]]$Tags)
    $bestTag = ""
    $bestVer = $null
    foreach ($tag in $Tags) {
        if ($tag -match '^herdr-agy-resume-v([0-9]+\.[0-9]+\.[0-9]+)$') {
            $ver = [version]$Matches[1]
            if ($null -eq $bestVer -or $ver -gt $bestVer) {
                $bestVer = $ver
                $bestTag = $tag
            }
        }
    }
    return $bestTag
}

function Get-NewestTagViaGh {
    param([string]$RepoSlug)
    $tags = New-Object System.Collections.Generic.List[string]
    for ($page = 1; $page -le 20; $page++) {
        $raw = & gh api "repos/$RepoSlug/releases?per_page=100&page=$page" 2>$null
        if ($LASTEXITCODE -ne 0) {
            return ""
        }
        if ([string]::IsNullOrWhiteSpace(($raw -join ""))) {
            break
        }
        $releases = ($raw -join "`n") | ConvertFrom-Json
        if ($null -eq $releases) {
            break
        }
        $list = @($releases)
        foreach ($rel in $list) {
            if (($rel.PSObject.Properties["draft"] -and $rel.draft) -or ($rel.PSObject.Properties["prerelease"] -and $rel.prerelease)) {
                continue
            }
            if ($rel.PSObject.Properties["tag_name"] -and $rel.tag_name) {
                $tags.Add([string]$rel.tag_name)
            }
        }
        if ($list.Count -lt 100) {
            break
        }
    }
    return Select-NewestStableTag -Tags $tags.ToArray()
}

function Resolve-NewestTag {
    param([string]$RepoSlug)
    $tags = New-Object System.Collections.Generic.List[string]
    $headers = @{
        "Accept"     = "application/vnd.github+json"
        "User-Agent" = "herdr-agy-resume-installer"
    }
    for ($page = 1; $page -le 20; $page++) {
        $url = "https://api.github.com/repos/$RepoSlug/releases?per_page=100&page=$page"
        try {
            $resp = Invoke-WebRequest -Uri $url -Headers $headers -UseBasicParsing
            $releases = $resp.Content | ConvertFrom-Json
            if ($null -eq $releases) {
                break
            }
            $list = @($releases)
            foreach ($rel in $list) {
                if ($rel.draft -or $rel.prerelease) {
                    continue
                }
                if ($rel.tag_name) {
                    $tags.Add([string]$rel.tag_name)
                }
            }
            if ($list.Count -lt 100) {
                break
            }
        } catch {
            if ((Test-IsPrivateOrMissingHttpError -Exception $_.Exception) -and (Test-GhAuthenticated)) {
                Write-Host "==> public releases API returned 401/403/404; retrying via authenticated gh CLI"
                return Get-NewestTagViaGh -RepoSlug $RepoSlug
            }
            Fail "failed to query releases from $url ($($_.Exception.Message)). Repository '$RepoSlug' may be private or have no published herdr-agy-resume-v* release yet; run 'gh auth login' for private releases or pass -FromSource."
        }
    }
    return Select-NewestStableTag -Tags $tags.ToArray()
}

function Invoke-DownloadFile {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$OutFile
    )
    $headers = @{ "User-Agent" = "herdr-agy-resume-installer" }
    Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing
}

function Get-ExpectedChecksum {
    param(
        [Parameter(Mandatory = $true)][string]$ChecksumsPath,
        [Parameter(Mandatory = $true)][string]$AssetName
    )
    foreach ($line in (Get-Content -Path $ChecksumsPath)) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            continue
        }
        if ($trimmed -match '^([0-9a-fA-F]{64})\s+[*]?(\./)?(.+)$') {
            $hash = $Matches[1].ToLowerInvariant()
            $name = $Matches[3].Trim()
            if ($name -eq $AssetName) {
                return $hash
            }
        }
    }
    return ""
}

if ([string]::IsNullOrWhiteSpace($Repo)) {
    if (-not [string]::IsNullOrWhiteSpace($env:HERDR_AGY_RESUME_REPO)) {
        $Repo = $env:HERDR_AGY_RESUME_REPO.Trim()
    } else {
        $Repo = "giovannizhu/herdr-works"
    }
}

if ([string]::IsNullOrWhiteSpace($BinDir)) {
    $userProfile = $env:USERPROFILE
    if ([string]::IsNullOrWhiteSpace($userProfile)) {
        $userProfile = [Environment]::GetFolderPath("UserProfile")
    }
    if ([string]::IsNullOrWhiteSpace($userProfile)) {
        Fail "could not resolve USERPROFILE; pass -BinDir explicitly"
    }
    $BinDir = Join-Path (Join-Path $userProfile ".local") "bin"
}

$Version = $Version.Trim()
if ($Version -match '^[vV](.+)$') {
    $Version = $Matches[1]
}

$arch = Resolve-TargetArch
$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("herdr-agy-resume-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null

$stagedPath = ""
try {
    $candidateBin = Join-Path $tmpRoot "herdr-agy-resume.exe"

    if ($FromSource) {
        if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
            Fail "go is required for -FromSource"
        }
        $cliDir = Join-Path $PSScriptRoot "cli"
        $goMod = Join-Path $cliDir "go.mod"
        if (-not (Test-Path -Path $goMod -PathType Leaf)) {
            Fail "source module not found at $cliDir"
        }
        $buildVer = if ([string]::IsNullOrWhiteSpace($Version)) { "dev" } else { $Version }
        Write-Host "==> building herdr-agy-resume ($buildVer) for windows/$arch from source"
        $prevCgo = $env:CGO_ENABLED
        $prevGoos = $env:GOOS
        $prevGoarch = $env:GOARCH
        Push-Location $cliDir
        try {
            $env:CGO_ENABLED = "0"
            $env:GOOS = "windows"
            $env:GOARCH = $arch
            & go build -trimpath -buildvcs=false -ldflags "-s -w -buildid= -X main.version=$buildVer" -o $candidateBin ./cmd/herdr-agy-resume
            if ($LASTEXITCODE -ne 0) {
                Fail "go build failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
            $env:CGO_ENABLED = $prevCgo
            $env:GOOS = $prevGoos
            $env:GOARCH = $prevGoarch
        }
    } else {
        $asset = "herdr-agy-resume-windows-$arch.zip"
        if ([string]::IsNullOrWhiteSpace($Version)) {
            Write-Host "==> looking up the newest herdr-agy-resume release in $Repo"
            $tag = Resolve-NewestTag -RepoSlug $Repo
            if ([string]::IsNullOrWhiteSpace($tag)) {
                Fail "no herdr-agy-resume release (tag herdr-agy-resume-v<x.y.z>) found in '$Repo'; publish a release, run 'gh auth login' for private repos, or pass -FromSource"
            }
            $Version = $tag.Substring("herdr-agy-resume-v".Length)
        } else {
            $tag = "herdr-agy-resume-v$Version"
        }

        $baseUrl = "https://github.com/$Repo/releases/download/$tag"
        $checksumsFile = Join-Path $tmpRoot "SHA256SUMS"
        $assetFile = Join-Path $tmpRoot $asset

        Write-Host "==> downloading $asset from $baseUrl"
        $downloaded = $false
        try {
            Invoke-DownloadFile -Uri "$baseUrl/SHA256SUMS" -OutFile $checksumsFile
            Invoke-DownloadFile -Uri "$baseUrl/$asset" -OutFile $assetFile
            $downloaded = $true
        } catch {
            if ((Test-IsPrivateOrMissingHttpError -Exception $_.Exception) -and (Test-GhAuthenticated)) {
                Write-Host "==> public download returned 401/403/404; retrying release $tag via authenticated gh CLI"
                & gh release download $tag --repo $Repo --pattern "SHA256SUMS" --pattern $asset --dir $tmpRoot --clobber
                if ($LASTEXITCODE -ne 0) {
                    Fail "gh release download failed for $tag in '$Repo'; check release assets or use -FromSource"
                }
                $downloaded = $true
            } else {
                Fail "download failed for $asset from $baseUrl ($($_.Exception.Message)). Repository '$Repo' may be private or release '$tag' may not exist; run 'gh auth login' or pass -FromSource."
            }
        }

        if (-not $downloaded -or -not (Test-Path -Path $checksumsFile -PathType Leaf)) {
            Fail "SHA256SUMS was not downloaded; refusing to install"
        }
        if (-not (Test-Path -Path $assetFile -PathType Leaf)) {
            Fail "$asset was not downloaded; refusing to install"
        }

        $expectedHash = Get-ExpectedChecksum -ChecksumsPath $checksumsFile -AssetName $asset
        if ([string]::IsNullOrWhiteSpace($expectedHash)) {
            Fail "checksum for $asset is not listed in SHA256SUMS; refusing to install"
        }
        $actualHash = (Get-FileHash -Path $assetFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
            Fail "checksum mismatch for $asset (expected $expectedHash, got $actualHash); refusing to install"
        }
        Write-Host "==> checksum verified ($actualHash)"

        $extractDir = Join-Path $tmpRoot "extract"
        New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
        Expand-Archive -Path $assetFile -DestinationPath $extractDir -Force
        $extractedBin = Join-Path $extractDir "herdr-agy-resume.exe"
        if (-not (Test-Path -Path $extractedBin -PathType Leaf)) {
            Fail "archive $asset did not contain herdr-agy-resume.exe"
        }
        Move-Item -Path $extractedBin -Destination $candidateBin -Force
    }

    $reported = (& $candidateBin --version 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        Fail "downloaded binary does not run on this computer ($reported)"
    }

    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
    $dest = Join-Path $BinDir "herdr-agy-resume.exe"
    $oldPath = "$dest.old"
    $stagedPath = Join-Path $BinDir (".herdr-agy-resume.install." + $PID + ".exe")

    if (Test-Path -Path $dest -PathType Leaf) {
        Write-Host "==> stopping existing herdr-agy-resume daemon before upgrade"
        try {
            & $dest daemon stop --json 2>$null | Out-Null
        } catch {
            # Best-effort stop; proceed with safe rename replacement.
        }
    }

    Copy-Item -Path $candidateBin -Destination $stagedPath -Force

    if (Test-Path -Path $oldPath -PathType Leaf) {
        try {
            Remove-Item -Path $oldPath -Force -ErrorAction SilentlyContinue
        } catch {
            # Ignore if an older binary handle is still releasing.
        }
    }

    $movedOld = $false
    try {
        if (Test-Path -Path $dest -PathType Leaf) {
            Move-Item -Path $dest -Destination $oldPath -Force
            $movedOld = $true
        }
        Move-Item -Path $stagedPath -Destination $dest -Force
        $stagedPath = ""
    } catch {
        if ($movedOld -and (Test-Path -Path $oldPath -PathType Leaf) -and -not (Test-Path -Path $dest -PathType Leaf)) {
            try {
                Move-Item -Path $oldPath -Destination $dest -Force
            } catch {
                # Best-effort rollback.
            }
        }
        Fail "failed to place $dest ($($_.Exception.Message))"
    }

    if (Test-Path -Path $oldPath -PathType Leaf) {
        try {
            Remove-Item -Path $oldPath -Force -ErrorAction SilentlyContinue
        } catch {
            # Old executable may remain until process handle fully closes.
        }
    }

    Write-Host "==> installed $($reported.Trim()) at $dest"

    if (-not $NoConfigure) {
        Write-Host "==> configuring Stop Hook and Host Daemon service"
        & $dest install --json
        if ($LASTEXITCODE -ne 0) {
            Fail "herdr-agy-resume install --json failed with exit code $LASTEXITCODE"
        }
    }

    $pathEntries = @()
    if (-not [string]::IsNullOrWhiteSpace($env:PATH)) {
        $pathEntries = @($env:PATH -split ';' | ForEach-Object { $_.Trim().TrimEnd('\').ToLowerInvariant() } | Where-Object { $_ -ne "" })
    }
    $normalizedBinDir = $BinDir.Trim().TrimEnd('\').ToLowerInvariant()
    if ($pathEntries -notcontains $normalizedBinDir) {
        Write-Host "note: $BinDir is not on your PATH; add it to your User PATH environment variable to run herdr-agy-resume by name."
    }
} finally {
    if (-not [string]::IsNullOrWhiteSpace($stagedPath) -and (Test-Path -Path $stagedPath -PathType Leaf)) {
        Remove-Item -Path $stagedPath -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -Path $tmpRoot) {
        Remove-Item -Path $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

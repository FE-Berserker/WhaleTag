/**
 * The PowerShell sources behind Windows folder sharing (docs/22). Windows
 * PowerShell 5.1 is the target (`powershell.exe`, present on every supported
 * Windows); the scripts are ASCII-only and are written with a UTF-8 BOM by
 * `run.ts` so 5.1 cannot misread them as ANSI.
 *
 * Five scripts, each reading `input.json` from its own folder and writing
 * `result.json` next to it:
 *   - STATUS_SCRIPT  — read-only, runs as the normal user.
 *   - APPLY_SCRIPT   — makes Windows match a draft (docs/22 §3): the list of
 *                      shared folders, the computer's share users, or who may
 *                      open one shared folder how; creates, re-points
 *                      and removes the shares, creates and removes the local
 *                      accounts and sets their passwords, and grants and
 *                      revokes the share and NTFS rights; must run elevated.
 *   - ELEVATE_SCRIPT — launcher that runs APPLY_SCRIPT through UAC
 *                      (`Start-Process -Verb RunAs`) and records a declined
 *                      prompt as `{ cancelled: true }`.
 *   - LIST_SHARES_SCRIPT — read-only: the disk shares of another computer
 *                      (`NetShareEnum`).
 *   - CONNECT_SCRIPT — opens a session to another computer's share, on
 *                      request saving its credentials in Windows Credential
 *                      Manager; runs as the normal user.
 *
 * Keep every script free of `${` and backticks: they are stored in
 * `String.raw` templates — the one deliberate exception is APPLY_SCRIPT,
 * which splices NAME_RULES_SCRIPT in with a `${}` interpolation. Avoid the
 * automatic variables `$input` / `$args`.
 */

/**
 * The share-name and account-name rules of win-share-rules.ts, once more in
 * PowerShell: APPLY_SCRIPT runs elevated and trusts nothing it is handed, so
 * it checks every name again with the same character sets and the same
 * refusals on top (the administrative share names, a name that is all blank,
 * the DOS device names, a trailing dot on an account). scripts.test.ts feeds
 * both sides the same vectors, so the two cannot drift apart unnoticed.
 */
export const NAME_RULES_SCRIPT = String.raw`$accountNamePattern = '^[^"/\\[\]:;|=,+*?<>@\s\uFEFF\x00-\x1f\x7f-\x9f]{1,20}$'
$shareNamePattern = '^[^\\/\]\[:|<>\+=;,*?"\x00-\x1f\x7f-\x9f]{1,80}$'
$reservedShareNames = @('admin$', 'c$', 'ipc$', 'print$')
$reservedAccountNames = @('con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9', 'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9')
function Test-ShareName([string]$Name) {
    if ($Name -cnotmatch $shareNamePattern) { return $false }
    if (($Name -replace '[\s\uFEFF]', '').Length -eq 0 -or $Name.EndsWith('$')) { return $false }
    return ($reservedShareNames -cnotcontains $Name.ToLowerInvariant())
}
function Test-AccountName([string]$Name) {
    if ($Name -cnotmatch $accountNamePattern) { return $false }
    if ($Name.EndsWith('.')) { return $false }
    return ($reservedAccountNames -cnotcontains $Name.ToLowerInvariant())
}
`;

/**
 * Read-only: for every share name in `shares`, that share if Windows has it
 * (null otherwise, in the order given), and for each account in `accounts`,
 * whether it exists and whether WhaleTag created it (`managed`, judged by
 * the Description marker — the same test APPLY_SCRIPT applies).
 */
export const STATUS_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$req = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'input.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$result = [ordered]@{ ok = $true; computerName = [Environment]::MachineName; shares = @(); accounts = @(); errors = @() }
try {
    foreach ($item in @($req.shares)) {
        $shareName = [string]$item
        $share = Get-SmbShare -Name $shareName -ErrorAction SilentlyContinue
        if ($share) {
            $access = @(Get-SmbShareAccess -Name $shareName | ForEach-Object { [ordered]@{ account = [string]$_.AccountName; right = [string]$_.AccessRight } })
            $result.shares += [ordered]@{ name = [string]$share.Name; path = [string]$share.Path; access = $access }
        } else { $result.shares += $null }
    }
    foreach ($item in @($req.accounts)) {
        $n = [string]$item
        if ($n.Length -eq 0) { continue }
        $lu = Get-LocalUser -Name $n -ErrorAction SilentlyContinue
        $enabled = $false
        $managed = $false
        if ($lu) {
            $enabled = [bool]$lu.Enabled
            $managed = ([string]$lu.Description) -like 'WhaleTag folder share*'
        }
        $result.accounts += [ordered]@{ name = $n; exists = [bool]$lu; enabled = $enabled; managed = $managed }
    }
} catch {
    $result.ok = $false
    $result.errors += [string]$_.Exception.Message
}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8
`;

/**
 * Elevated. Every part of the request is optional; the settings page sends
 * the first four together, the share workbench only `share`:
 *   - `shares` — the whole list of shared folders (`name`, `path`, `users` as
 *     `{ name, permission }`); every share on it is created or re-pointed and
 *     gets exactly those users' share and folder rights. The shares named in
 *     `removeShares` (`name`, `path`) go, and the folder each of them — or a
 *     re-pointed share — stops sharing loses the grants of the accounts in
 *     `accounts`, unless a staying share still shares it.
 *   - `users` — the computer's whole list of share users (`name`, `password`):
 *     created with that password, or given it when they exist and WhaleTag
 *     created them. The accounts in `removeUsers` lose their rights on every
 *     share in `keptShares` (`name`, `path`) and are deleted.
 *   - `share` (`name`, `path`, `users`) — one existing shared folder, given
 *     exactly those users' share and folder rights.
 *
 * Every folder arrives as its real path (links resolved) after the main
 * process checked what it is; the script checks again that nothing between
 * the folder and the drive root is a link now — between the check and this
 * elevated run another process of the signed-in user has all the time the
 * UAC prompt takes to replace the folder, or a folder above it, by a link to
 * somewhere else, and the hash guard binds the input file, not the folder it
 * names. A link anywhere above is a changed folder, and is refused.
 * The folders that only lose grants (`removeShares`, `keptShares[].path`,
 * the `$leaving` list) are not worth a refused run: a link above one of them
 * (the same swap, during the same prompt) means `icacls` would edit the ACL
 * of wherever the link points, so that folder is left exactly as it is and
 * the run reports it in `skipped`; the next apply without the link does it.
 *
 * Everything is checked before anything changes, so a draft with a mistake
 * costs no change at all; then the accounts are made, then the shares, then
 * the one access list. `dryRun` only collects the step descriptions (`plan`)
 * without changing anything; otherwise every step is attempted and failures are collected in
 * `errors` (a missing share or account is not an error, it is what the step
 * creates). `ok` is true only when `errors` is empty. When a run fails, the
 * shares and accounts it created are removed again and a share it re-pointed
 * is pointed back (`rolledBack`), so Windows is never left with a share that
 * WhaleTag does not track; what could not be undone is listed in
 * `rollbackErrors`. Nothing a run removed is put back.
 */
export const APPLY_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$req = Get-Content -LiteralPath (Join-Path $dir 'input.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$plan = New-Object System.Collections.ArrayList
$errors = New-Object System.Collections.ArrayList
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
$marker = 'WhaleTag folder share'
$dryRun = [bool]$req.dryRun
$userListKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'
# The same name rules win-share-rules.ts enforces; checked again here
# because this script runs elevated and trusts nothing it is handed.
${NAME_RULES_SCRIPT}
# Grants name the local account explicitly: on a domain-joined computer a bare
# name may resolve to a domain account of the same name.
$accountPrefix = [Environment]::MachineName + '\'
# The computer's share users, in every kind of request: only their folder
# grants are ever taken away.
$pool = @($req.accounts | ForEach-Object { [string]$_ })

$createdShares = New-Object System.Collections.ArrayList
$createdUsers = New-Object System.Collections.ArrayList
$repointed = New-Object System.Collections.ArrayList
# Every share and folder a grant of this run may touch, for undoing a failed run.
$allShares = New-Object System.Collections.ArrayList
$allFolders = New-Object System.Collections.ArrayList
# Folders that were to lose grants but are reached through a link now.
$skipped = New-Object System.Collections.ArrayList

function Invoke-Step([string]$Description, [scriptblock]$Action, [object[]]$StepArguments = @()) {
    if ($dryRun) { $plan.Add($Description) | Out-Null; return }
    try { & $Action @StepArguments | Out-Null } catch { $errors.Add($Description + ': ' + [string]$_.Exception.Message) | Out-Null }
}
function Invoke-Icacls([string]$Folder, [string[]]$Arguments) {
    # Native stderr under a Stop preference becomes a terminating error even
    # for exit code 0, so relax it here and judge by the exit code instead.
    $ErrorActionPreference = 'Continue'
    $out = & $icacls $Folder @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) { throw (($out | ForEach-Object { [string]$_ }) -join ' ') }
}
function Test-ManagedUser($LocalUser, [string]$Name) {
    return [bool]($LocalUser -and ([string]$LocalUser.Description -like ($marker + '*')))
}
function Remove-ManagedUser([string]$Name) {
    Remove-LocalUser -Name $Name
    # The logon-screen hiding entry would outlive the account and hide the
    # next account of that name, so it goes with the account.
    if (Test-Path -LiteralPath $userListKey) { Remove-ItemProperty -Path $userListKey -Name $Name -ErrorAction SilentlyContinue }
}
function Get-LinkAbove([string]$Folder) {
    # The first link found walking from the folder up to its root (a
    # junction, a symbolic link, a mount point: all carry ReparsePoint), or
    # null for a folder whose whole path is real. DirectoryInfo.Parent works
    # on the spelling, so the walk does not follow what it is looking for.
    $item = Get-Item -LiteralPath $Folder -Force -ErrorAction SilentlyContinue
    while ($item) {
        if (([int]$item.Attributes -band [int][System.IO.FileAttributes]::ReparsePoint) -ne 0) { return [string]$item.FullName }
        $item = $item.Parent
    }
    return $null
}
function Add-Folder([string]$Folder) {
    if ($Folder.Length -gt 0) { $allFolders.Add($Folder) | Out-Null }
}
function Test-RemovalFolder([string]$Folder) {
    # Only for a folder about to lose grants, never one about to be shared
    # (that is refused in step 1). A link above it means the grant removal
    # would land on the link's target: leave the folder alone and say so.
    $link = Get-LinkAbove $Folder
    if ($link) {
        $message = $Folder + ' is reached through a link now (' + $link + '); its grants were left as they are'
        if ($skipped.IndexOf($message) -lt 0) { $skipped.Add($message) | Out-Null }
        return $false
    }
    return $true
}
function Remove-FolderGrant([string]$Account, [string]$Folder, [string]$What) {
    # Steps take their values as arguments: the script block runs in its own scope.
    $grant = $accountPrefix + $Account
    Invoke-Step ('Remove NTFS grant for ' + $Account + ' on ' + $What) { param($f, $acct) Invoke-Icacls -Folder $f -Arguments @('/remove:g', $acct) } @($Folder, $grant)
}

# Gives share $Name (over folder $Folder) exactly the users in $Users: everybody
# else is revoked, each of them is granted on the share and the folder.
function Sync-ShareAccess([string]$Name, [string]$Folder, $Users) {
    # A part left out is an empty list; wrapping a null would make a list holding nothing.
    $userList = @()
    if ($Users) { $userList = @($Users) }
    $wanted = @($userList | ForEach-Object { [string]$_.name })
    # Runs for a share just created too: New-SmbShare without access
    # parameters admits Everyone with Read access by design, and that
    # grant must not outlive this run. When the share does not exist (a
    # dry run, or a creation that failed above) there is nothing to read.
    $accessNow = @()
    if (Get-SmbShare -Name $Name -ErrorAction SilentlyContinue) { $accessNow = @(Get-SmbShareAccess -Name $Name) }
    foreach ($ace in $accessNow) {
        $accountName = ([string]$ace.AccountName -split '\\')[-1]
        if ($wanted -notcontains $accountName) {
            $acct = [string]$ace.AccountName
            Invoke-Step ('Revoke ' + $acct + ' from share ' + $Name) { param($n, $a) Revoke-SmbShareAccess -Name $n -AccountName $a -Force } @($Name, $acct)
            # A share user who no longer opens this folder keeps no grant on
            # it: a local grant would still let them at it from the console.
            if ($pool -contains $accountName) { Remove-FolderGrant $accountName $Folder $Folder }
        }
    }
    foreach ($u in $userList) {
        $uname = [string]$u.name
        $right = 'Read'
        if ([string]$u.permission -eq 'change') { $right = 'Change' }
        $ntfs = 'R'
        if ($right -eq 'Change') { $ntfs = 'M' }
        $qualified = $accountPrefix + $uname
        Invoke-Step ('Grant ' + $uname + ' ' + $right + ' on share ' + $Name) { param($n, $a, $r) Grant-SmbShareAccess -Name $n -AccountName $a -AccessRight $r -Force } @($Name, $qualified, $right)
        Invoke-Step ('Grant ' + $uname + ' ' + $ntfs + ' on ' + $Folder) { param($f, $acct, $perm) Invoke-Icacls -Folder $f -Arguments @('/grant:r', ($acct + ':(OI)(CI)' + $perm)) } @($Folder, $qualified, $ntfs)
    }
}

try {
    # What the computer should look like afterwards. Each part is optional:
    # the settings page sends folders and accounts together, the share
    # workbench sends the access list of one share.
    # Each is an empty list when left out: wrapping a null would make a list holding nothing.
    $sharesToSync = @(); if ($req.shares) { $sharesToSync = @($req.shares) }
    $removedShares = @(); if ($req.removeShares) { $removedShares = @($req.removeShares) }
    $keptShares = @(); if ($req.keptShares) { $keptShares = @($req.keptShares) }
    $poolUsers = @(); if ($req.users) { $poolUsers = @($req.users) }
    $removeUsers = @(); if ($req.removeUsers) { $removeUsers = @($req.removeUsers | ForEach-Object { [string]$_ }) }
    $accessShare = $null
    if ($req.share -and [string]$req.share.name) { $accessShare = @($req.share)[0] }

    # ---- 1. Checked first, all of it: nothing below runs on a draft with a mistake ----
    foreach ($u in $poolUsers) {
        $uname = [string]$u.name
        if (-not (Test-AccountName $uname)) {
            $errors.Add('Invalid account name: ' + $uname) | Out-Null
            continue
        }
        $lu = Get-LocalUser -Name $uname -ErrorAction SilentlyContinue
        if ([string]$u.password -and $lu -and -not (Test-ManagedUser $lu $uname)) {
            $errors.Add(('Account ' + $uname + ' already exists and was not created by WhaleTag; its password was left unchanged')) | Out-Null
        } elseif (-not [string]$u.password -and -not $lu) {
            $errors.Add(('Account ' + $uname + ' does not exist; enter a password to create it')) | Out-Null
        }
    }
    foreach ($rn in $removeUsers) {
        if ($rn.Length -gt 0 -and -not (Test-AccountName $rn)) { $errors.Add('Invalid account name: ' + $rn) | Out-Null }
    }
    $shareSpecs = @($sharesToSync)
    if ($accessShare) { $shareSpecs += $accessShare }
    foreach ($s in $shareSpecs) {
        $name = [string]$s.name
        $shareFolder = [string]$s.path
        if (-not (Test-ShareName $name)) {
            $errors.Add('Invalid share name: ' + $name) | Out-Null
            continue
        }
        if ($shareFolder.Length -eq 0 -or -not (Test-Path -LiteralPath $shareFolder -PathType Container)) {
            $errors.Add('Folder not found: ' + $shareFolder) | Out-Null
            continue
        }
        $link = Get-LinkAbove $shareFolder
        if ($link) {
            $errors.Add(('Folder changed since it was checked: ' + $shareFolder + ' is reached through a link now (' + $link + ')')) | Out-Null
            continue
        }
        $allShares.Add($s) | Out-Null
        Add-Folder $shareFolder
        $shareUsers = @(); if ($s.users) { $shareUsers = @($s.users) }
        foreach ($u in $shareUsers) {
            $userName = [string]$u.name
            if (-not (Test-AccountName $userName)) {
                $errors.Add('Invalid account name: ' + $userName) | Out-Null
                continue
            }
            # An account this run creates is granted below; one that is not
            # there must not cost the share its access list.
            $createdHere = $false
            foreach ($cu in $poolUsers) { if ([string]$cu.name -eq $userName -and [string]$cu.password) { $createdHere = $true } }
            if (-not $createdHere -and -not $dryRun -and -not (Get-LocalUser -Name $userName -ErrorAction SilentlyContinue)) {
                $errors.Add(('Account ' + $userName + ' does not exist; add it under share users first')) | Out-Null
            }
        }
    }

    if ($errors.Count -eq 0) {
        # ---- 2. Accounts, before the shares that admit them ----
        foreach ($u in $poolUsers) {
            $uname = [string]$u.name
            $password = [string]$u.password
            if ($password.Length -eq 0) { continue }
            if (-not (Get-LocalUser -Name $uname -ErrorAction SilentlyContinue)) {
                Invoke-Step ('Create local user ' + $uname) {
                    param($n, $p)
                    $secure = ConvertTo-SecureString $p -AsPlainText -Force
                    New-LocalUser -Name $n -Password $secure -Description $marker -PasswordNeverExpires -AccountNeverExpires -UserMayNotChangePassword | Out-Null
                    if (-not (Test-Path -LiteralPath $userListKey)) { New-Item -Path $userListKey -Force | Out-Null }
                    New-ItemProperty -Path $userListKey -Name $n -Value 0 -PropertyType DWord -Force | Out-Null
                } @($uname, $password)
                if (-not $dryRun -and (Get-LocalUser -Name $uname -ErrorAction SilentlyContinue)) { $createdUsers.Add($uname) | Out-Null }
            } else {
                Invoke-Step ('Set password for ' + $uname) {
                    param($n, $p)
                    $secure = ConvertTo-SecureString $p -AsPlainText -Force
                    Set-LocalUser -Name $n -Password $secure
                } @($uname, $password)
            }
        }
        foreach ($rn in $removeUsers) {
            if ($rn.Length -eq 0) { continue }
            foreach ($s in $keptShares) {
                $sn = [string]$s.name
                $sp = [string]$s.path
                if (Get-SmbShare -Name $sn -ErrorAction SilentlyContinue) {
                    foreach ($ace in @(Get-SmbShareAccess -Name $sn)) {
                        if (([string]$ace.AccountName -split '\\')[-1] -eq $rn) {
                            $sa = [string]$ace.AccountName
                            Invoke-Step ('Revoke ' + $rn + ' from share ' + $sn) { param($n, $a) Revoke-SmbShareAccess -Name $n -AccountName $a -Force } @($sn, $sa)
                        }
                    }
                }
                if ($sp.Length -gt 0 -and (Test-Path -LiteralPath $sp -PathType Container) -and (Test-RemovalFolder $sp)) { Remove-FolderGrant $rn $sp $sp }
            }
            $lu = Get-LocalUser -Name $rn -ErrorAction SilentlyContinue
            if (Test-ManagedUser $lu $rn) {
                Invoke-Step ('Delete local user ' + $rn) { param($n) Remove-ManagedUser $n } @($rn)
            }
        }

        # ---- 3. The shares: off the folders that stop being shared, then the list ----
        if ($sharesToSync.Count -gt 0 -or $removedShares.Count -gt 0) {
            # Folders that stop being shared: those of the shares that go, and
            # the ones the staying shares are moved off. The shares go first,
            # so what a staying share is given below is not taken away after.
            $leaving = New-Object System.Collections.ArrayList
            foreach ($r in $removedShares) {
                $oldName = [string]$r.name
                if ($oldName.Length -eq 0) { continue }
                $oldFolder = [string]$r.path
                if ($oldFolder.Length -gt 0) { $leaving.Add($oldFolder) | Out-Null }
                $old = Get-SmbShare -Name $oldName -ErrorAction SilentlyContinue
                if ($old) {
                    Invoke-Step ('Remove share ' + $oldName) { param($n) Remove-SmbShare -Name $n -Force } @($oldName)
                    $oldPath = [string]$old.Path
                    if ($oldPath.Length -gt 0) { $leaving.Add($oldPath) | Out-Null }
                }
            }
            foreach ($s in $sharesToSync) {
                $existing = Get-SmbShare -Name ([string]$s.name) -ErrorAction SilentlyContinue
                if ($existing -and [string]$existing.Path -ne [string]$s.path) { $leaving.Add([string]$existing.Path) | Out-Null }
            }
            # No folder twice: a share's saved folder is usually also the one Windows has.
            for ($i = 0; $i -lt $leaving.Count; $i++) {
                $gone = [string]$leaving[$i]
                if ($leaving.IndexOf($gone) -ne $i) { continue }
                $stillShared = $false
                foreach ($s in $sharesToSync) { if ([string]$s.path -eq $gone) { $stillShared = $true } }
                # No folder twice, none a staying share still shares, none that is gone already.
                if ($stillShared -or -not (Test-Path -LiteralPath $gone -PathType Container)) { continue }
                if (-not (Test-RemovalFolder $gone)) { continue }
                foreach ($a in $pool) {
                    $an = [string]$a
                    if (-not (Test-AccountName $an)) { continue }
                    Remove-FolderGrant $an $gone $gone
                }
            }
            foreach ($s in $sharesToSync) {
                $name = [string]$s.name
                $folder = [string]$s.path
                $existing = Get-SmbShare -Name $name -ErrorAction SilentlyContinue
                if ($existing) {
                    if ([string]$existing.Path -ne $folder) {
                        $repointed.Add(@{ name = $name; from = [string]$existing.Path }) | Out-Null
                        Invoke-Step ('Point share ' + $name + ' at ' + $folder) { param($n, $f) Set-SmbShare -Name $n -Path $f -Force } @($name, $folder)
                    }
                } else {
                    Invoke-Step ('Create share ' + $name) { param($n, $f) New-SmbShare -Name $n -Path $f -Description $marker } @($name, $folder)
                    if (-not $dryRun -and (Get-SmbShare -Name $name -ErrorAction SilentlyContinue)) { $createdShares.Add($name) | Out-Null }
                }
                Sync-ShareAccess $name $folder $s.users
            }
        }

        # ---- 4. The access list of one share ----
        if ($accessShare) { Sync-ShareAccess ([string]$accessShare.name) ([string]$accessShare.path) $accessShare.users }
    }
} catch {
    $errors.Add([string]$_.Exception.Message) | Out-Null
}

$rollbackErrors = New-Object System.Collections.ArrayList
$rolledBack = $false
if (-not $dryRun -and $errors.Count -gt 0 -and ($createdShares.Count -gt 0 -or $createdUsers.Count -gt 0 -or $repointed.Count -gt 0)) {
    # A share left half-configured would stay online untracked, so undo what
    # this run changed; what cannot be undone is reported, not hidden.
    $rolledBack = $true
    foreach ($cs in $createdShares) {
        try { Remove-SmbShare -Name ([string]$cs) -Force -ErrorAction Stop } catch { $rollbackErrors.Add(('Remove share ' + $cs + ': ' + [string]$_.Exception.Message)) | Out-Null }
    }
    foreach ($r in $repointed) {
        try { Set-SmbShare -Name ([string]$r.name) -Path ([string]$r.from) -Force -ErrorAction Stop } catch { $rollbackErrors.Add(('Point share ' + $r.name + ' back at ' + $r.from + ': ' + [string]$_.Exception.Message)) | Out-Null }
    }
    foreach ($cu in $createdUsers) {
        $cun = [string]$cu
        foreach ($s in $allShares) {
            $sn = [string]$s.name
            if ($sn.Length -gt 0 -and (Get-SmbShare -Name $sn -ErrorAction SilentlyContinue)) {
                # Only what this run granted: a user created but never given a share has no entry to revoke.
                $aceName = ''
                foreach ($ace in @(Get-SmbShareAccess -Name $sn -ErrorAction SilentlyContinue)) {
                    if (([string]$ace.AccountName -split '\\')[-1] -eq $cun) { $aceName = [string]$ace.AccountName }
                }
                if ($aceName.Length -gt 0) {
                    try { Revoke-SmbShareAccess -Name $sn -AccountName $aceName -Force -ErrorAction Stop } catch { $rollbackErrors.Add(('Revoke ' + $cun + ' from share ' + $sn + ': ' + [string]$_.Exception.Message)) | Out-Null }
                }
            }
        }
        foreach ($pf in $allFolders) {
            $rollbackFolder = [string]$pf
            if ($rollbackFolder.Length -gt 0 -and (Test-Path -LiteralPath $rollbackFolder)) {
                try { Invoke-Icacls -Folder $rollbackFolder -Arguments @('/remove:g', ($accountPrefix + $cun)) } catch { $rollbackErrors.Add(('Remove NTFS grant for ' + $cun + ' on ' + $rollbackFolder + ': ' + [string]$_.Exception.Message)) | Out-Null }
            }
        }
        try { Remove-ManagedUser $cun } catch { $rollbackErrors.Add(('Delete local user ' + $cun + ': ' + [string]$_.Exception.Message)) | Out-Null }
    }
}

[ordered]@{ ok = ($errors.Count -eq 0); computerName = [Environment]::MachineName; dryRun = $dryRun; plan = @($plan); errors = @($errors); rolledBack = $rolledBack; rollbackErrors = @($rollbackErrors); skipped = @($skipped) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $dir 'result.json') -Encoding UTF8
`;

/**
 * Launcher (normal user): runs `apply.ps1` elevated. A declined UAC prompt
 * yields `{ cancelled: true }`; any other failure to start (policy, a missing
 * executable, a provider error) is reported as an error instead, so the
 * user is not told they cancelled something they never saw.
 *
 * The two payloads are hashed by `Get-Sha256` (defined on both sides of the
 * guard): `Get-FileHash` where Windows PowerShell can load it, .NET where it
 * cannot — it is a script function of a built-in module, not a compiled
 * cmdlet, and on some machines module auto-loading does not find it.
 */
export const ELEVATE_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$resultPath = Join-Path $dir 'result.json'
$applyPath = Join-Path $dir 'apply.ps1'
$inputPath = Join-Path $dir 'input.json'
function Get-Sha256([string]$p) {
    try {
        if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $p -ErrorAction Stop).Hash }
    } catch { }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($p)
        try { return (($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) -join '').ToUpperInvariant() } finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}
try {
    $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # Script and input are hashed here, right after they were written, and the
    # elevated side runs the script only while both hashes still hold: this
    # folder is writable for the signed-in user, so either file could be
    # swapped during the prompt (another folder, another password).
    $expected = Get-Sha256 $applyPath
    $expectedInput = Get-Sha256 $inputPath
    $guard = @'
function Get-Sha256([string]$p) {
    try {
        if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $p -ErrorAction Stop).Hash }
    } catch { }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($p)
        try { return (($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) -join '').ToUpperInvariant() } finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}
$apply = __APPLY__
$expected = __EXPECTED__
$inputFile = __INPUT__
$expectedInput = __EXPECTED_INPUT__
$result = __RESULT__
$exe = __EXE__
if (-not (Test-Path -LiteralPath $apply) -or (Get-Sha256 $apply) -ne $expected -or -not (Test-Path -LiteralPath $inputFile) -or (Get-Sha256 $inputFile) -ne $expectedInput) {
    [ordered]@{ ok = $false; computerName = [Environment]::MachineName; errors = @('The sharing script or its input changed before it could run; nothing was applied.') } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $result -Encoding UTF8
    exit 3
}
& $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $apply
exit $LASTEXITCODE
'@
    function Quote([string]$s) { "'" + $s.Replace("'", "''") + "'" }
    $guard = $guard.Replace('__APPLY__', (Quote $applyPath)).Replace('__EXPECTED__', (Quote $expected)).Replace('__INPUT__', (Quote $inputPath)).Replace('__EXPECTED_INPUT__', (Quote $expectedInput)).Replace('__RESULT__', (Quote $resultPath)).Replace('__EXE__', (Quote $exe))
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($guard))
    Start-Process -FilePath $exe -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -Verb RunAs -Wait -PassThru -WindowStyle Hidden | Out-Null
} catch {
    if (-not (Test-Path -LiteralPath $resultPath)) {
        # ERROR_CANCELLED (1223) is the only cancellation; Start-Process may
        # hand it over directly or wrapped in another exception.
        $cancelled = $false
        $ex = $_.Exception
        while ($ex) {
            if ($ex -is [System.ComponentModel.Win32Exception] -and $ex.NativeErrorCode -eq 1223) { $cancelled = $true }
            $ex = $ex.InnerException
        }
        if (-not $cancelled -and ([string]$_.Exception.Message -match 'cancel(l)?ed by the user')) { $cancelled = $true }
        [ordered]@{ ok = $false; cancelled = $cancelled; computerName = [Environment]::MachineName; errors = @([string]$_.Exception.Message) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultPath -Encoding UTF8
    }
}
`;

/**
 * Read-only: the disk shares of the computer named `host` (`NetShareEnum`
 * level 1). Special and hidden shares (`C$`, `IPC$`, print shares) are left
 * out. `code` is the Windows error when the list could not be read.
 */
export const LIST_SHARES_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$req = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'input.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$result = [ordered]@{ ok = $false; shares = @(); code = 0; needsCredentials = $false; message = '' }
try {
    # The session host (run.ts) keeps what a script loaded, so the type may be there already.
    if (-not ('WhaleShareEnum' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WhaleShareEnum {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct SHARE_INFO_1 { public string netname; public uint type; public string remark; }
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetShareEnum(string servername, int level, out IntPtr bufptr, int prefmaxlen, out int entriesread, out int totalentries, out int resume);
    [DllImport("netapi32.dll")]
    private static extern int NetApiBufferFree(IntPtr Buffer);
    public static SHARE_INFO_1[] List(string server) {
        IntPtr buf = IntPtr.Zero;
        int read;
        int total;
        int resume = 0;
        int rc = NetShareEnum(server, 1, out buf, -1, out read, out total, out resume);
        if (rc != 0) throw new InvalidOperationException("NetShareEnum:" + rc);
        try {
            SHARE_INFO_1[] items = new SHARE_INFO_1[read];
            int size = Marshal.SizeOf(typeof(SHARE_INFO_1));
            for (int i = 0; i < read; i++) {
                items[i] = (SHARE_INFO_1)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + i * size), typeof(SHARE_INFO_1));
            }
            return items;
        } finally { NetApiBufferFree(buf); }
    }
    public static bool IsDiskShare(uint type) { return (type & 2147483648u) == 0 && (type & 15u) == 0; }
}
'@
    }
    $server = '\\' + [string]$req.host
    $items = [WhaleShareEnum]::List($server)
    $result.ok = $true
    $result.shares = @($items | Where-Object { [WhaleShareEnum]::IsDiskShare($_.type) } | ForEach-Object { [ordered]@{ name = [string]$_.netname; comment = [string]$_.remark } })
} catch {
    $msg = [string]$_.Exception.Message
    if ($msg -match 'NetShareEnum:(\d+)') { $result.code = [int]$Matches[1] } else { $result.code = -1; $result.message = $msg }
    $code = [int]$result.code
    $result.needsCredentials = ($code -eq 1326 -or $code -eq 5 -or $code -eq 86)
}
$result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8
`;

/**
 * Opens a session to `\\host\share` as the normal user (`WNetAddConnection2`,
 * temporary and without a drive letter) with the given account, or with the
 * credentials Windows already uses when the account is empty. On 1219 (this
 * Windows already talks to that computer as somebody else) the device-less
 * sessions to it are dropped and the connection is tried once more (with
 * `force`, even while files on them are open). With
 * `remember` the credentials go to Windows Credential Manager — never to a
 * WhaleTag file — unless Windows already keeps credentials for that computer
 * under another account: those are left alone and `credentialConflict` names
 * them. The password reaches the script only through `input.json`, which
 * `run.ts` deletes with its folder.
 */
export const CONNECT_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$req = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'input.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$result = [ordered]@{ ok = $false; code = 0; retried = $false; remembered = $false; credentialConflict = ''; message = '' }
try {
    # The session host (run.ts) keeps what a script loaded, so the type may be there already.
    if (-not ('WhaleShareConnect' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
public static class WhaleShareConnect {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private class NETRESOURCE {
        public int dwScope = 0;
        public int dwType = 1;
        public int dwDisplayType = 0;
        public int dwUsage = 0;
        public string lpLocalName;
        public string lpRemoteName;
        public string lpComment;
        public string lpProvider;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    private static extern int WNetAddConnection2W(NETRESOURCE lpNetResource, string lpPassword, string lpUserName, int dwFlags);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    private static extern int WNetCancelConnection2W(string lpName, int dwFlags, bool fForce);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(ref CREDENTIAL cred, int flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr credential);
    public static int Connect(string remote, string user, string password) {
        NETRESOURCE r = new NETRESOURCE();
        r.lpRemoteName = remote;
        return WNetAddConnection2W(r, password.Length == 0 ? null : password, user.Length == 0 ? null : user, 4);
    }
    public static int Disconnect(string remote, bool force) { return WNetCancelConnection2W(remote, 0, force); }
    public static string StoredCredentialUser(string target) {
        IntPtr p;
        if (!CredReadW(target, 2, 0, out p)) return null;
        try {
            CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
            return c.UserName;
        } finally { CredFree(p); }
    }
    public static int SaveCredential(string target, string user, string password) {
        byte[] blob = System.Text.Encoding.Unicode.GetBytes(password);
        if (blob.Length > 2560) return 87;
        IntPtr p = Marshal.AllocHGlobal(blob.Length);
        try {
            Marshal.Copy(blob, 0, p, blob.Length);
            CREDENTIAL c = new CREDENTIAL();
            c.Type = 2;
            c.TargetName = target;
            c.UserName = user;
            c.CredentialBlob = p;
            c.CredentialBlobSize = blob.Length;
            c.Persist = 2;
            return CredWriteW(ref c, 0) ? 0 : Marshal.GetLastWin32Error();
        } finally { Marshal.FreeHGlobal(p); }
    }
}
'@
    }
    $serverName = [string]$req.host
    $remote = '\\' + $serverName + '\' + [string]$req.share
    $account = [string]$req.userName
    $secret = [string]$req.password
    $force = [bool]$req.force
    $code = [WhaleShareConnect]::Connect($remote, $account, $secret)
    if ($code -eq 1219) {
        [void][WhaleShareConnect]::Disconnect($remote, $force)
        [void][WhaleShareConnect]::Disconnect('\\' + $serverName + '\IPC$', $force)
        $result.retried = $true
        $code = [WhaleShareConnect]::Connect($remote, $account, $secret)
    }
    $result.code = $code
    if ($code -eq 0) {
        $result.ok = $true
        if ([bool]$req.remember -and $secret.Length -gt 0) {
            if ($account.Length -eq 0) {
                $result.message = 'No account given: the connection used the account Windows is signed in with, so there is nothing new to remember'
            } else {
                $credAccount = $account
                if (-not ($account.Contains('\') -or $account.Contains('@'))) { $credAccount = $serverName + '\' + $account }
                $stored = [WhaleShareConnect]::StoredCredentialUser($serverName)
                if ($stored -and $stored -ne $credAccount) {
                    $result.credentialConflict = $stored
                    $result.message = ('Windows already keeps credentials for ' + $serverName + ' as ' + $stored + '; they were left unchanged')
                } elseif ([WhaleShareConnect]::SaveCredential($serverName, $credAccount, $secret) -eq 0) { $result.remembered = $true }
            }
        }
    }
} catch {
    $result.code = -1
    $result.message = [string]$_.Exception.Message
}
$result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'result.json') -Encoding UTF8
`;

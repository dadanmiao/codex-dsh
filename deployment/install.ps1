param([switch]$SkipCodex, [switch]$SkipTuiAlias)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$dsh = (Get-Command dsh.cmd).Source
$node = (Get-Command node.exe).Source
$desktop = (Resolve-Path (Join-Path (Split-Path $dsh) '../../../../DeepSeek Harness.exe')).Path
$version = & $dsh --version
if ($LASTEXITCODE -ne 0 -or $version -ne '0.2.2-rc.3') { throw "需要 Harness 0.2.2-rc.3，检测到 $version" }
$dshData = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$desktopProfile = Join-Path $dshData 'profiles/desktop'
if (-not (Test-Path -LiteralPath (Join-Path $desktopProfile 'package.json'))) { throw '找不到现有 Desktop profile' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$runtime = Join-Path $project '.runtime'
$jobs = Join-Path $runtime 'jobs'
$private = Join-Path $env:LOCALAPPDATA 'Codex-DSH'
$install = Join-Path $private '0.1.0'
$inbox = Join-Path ([System.IO.Path]::GetTempPath()) ('Codex-DSH-' + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
$backup = Join-Path $runtime "backups/$stamp"
$running = Get-Process | Where-Object { $_.Path -eq $desktop }
if ($running -and (Test-Path -LiteralPath (Join-Path $install 'package.json'))) {
    throw '更新已部署的插件前，请从 Desktop 应用菜单退出'
}

function Initialize-PrivateDirectory([string]$Path) {
    $directory = New-Item -ItemType Directory -Force -Path $Path
    if ($directory.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "拒绝重解析点 $Path" }
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $userSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl.SetOwner($userSid)
    foreach ($sid in $userSid, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')) {
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
            $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $directory.FullName -AclObject $acl
}

Initialize-PrivateDirectory $jobs
Initialize-PrivateDirectory $private
Initialize-PrivateDirectory $inbox
Initialize-PrivateDirectory $backup
foreach ($dir in 'requests','responses') { New-Item -ItemType Directory -Force -Path (Join-Path $inbox $dir) | Out-Null }
New-Item -ItemType Directory -Force -Path (Join-Path $jobs 'tasks'),$install | Out-Null
$utf8 = [System.Text.UTF8Encoding]::new($false)
New-Item -ItemType Directory -Force -Path (Join-Path $install 'src'),(Join-Path $install 'deployment') | Out-Null
foreach ($file in 'package.json','cordis.patch.yml','src/store.mjs','src/summary.mjs','src/cli.mjs','src/desktop.mjs','deployment/settings.json') {
    Copy-Item -LiteralPath (Join-Path $project $file) -Destination (Join-Path $install $file)
}
$config = @{jobs=$jobs; inbox=$inbox} | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $install 'deployment/local.json'), $config, $utf8)
foreach ($file in 'package.json','pnpm-lock.yaml','cordis.patch.yml','pnpm-workspace.yaml') {
    $path = Join-Path $desktopProfile $file
    if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination (Join-Path $backup "desktop-$file") }
}
& $dsh plugin --profile desktop add "link:$install"
if ($LASTEXITCODE -ne 0) { throw 'Desktop 插件安装失败' }
if (-not $SkipTuiAlias) { & (Join-Path $PSScriptRoot 'add-tui-alias.ps1') -BackupDirectory $backup }

if (-not $SkipCodex) {
    $codexDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $agents = Join-Path $codexDir 'AGENTS.md'
    $override = Join-Path $codexDir 'AGENTS.override.md'
    if (Test-Path -LiteralPath $override) { $agents = $override }
    $skillDir = Join-Path $env:USERPROFILE '.agents/skills/codex-dsh-dispatch'
    New-Item -ItemType Directory -Force -Path $skillDir | Out-Null
    $skillFile = Join-Path $skillDir 'SKILL.md'
    if (Test-Path -LiteralPath $skillFile) { Copy-Item -LiteralPath $skillFile -Destination (Join-Path $backup 'SKILL.md') }
    $skill = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'skill/SKILL.md'))
    $skill = $skill.Replace('@NODE@', $node).Replace('@CLI@', (Join-Path $install 'src/cli.mjs')).Replace('@DESKTOP@', $desktop)
    [System.IO.File]::WriteAllText($skillFile, $skill, $utf8)
    $previous = ''
    if (Test-Path -LiteralPath $agents) {
        Copy-Item -LiteralPath $agents -Destination (Join-Path $backup (Split-Path $agents -Leaf))
        $previous = [System.IO.File]::ReadAllText($agents)
    }
    $marker = '<!-- BEGIN codex-dsh-dispatch -->'
    $end = '<!-- END codex-dsh-dispatch -->'
    $rule = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'global-agents.md')).Trim()
    $block = "$marker`r`n$rule`r`n$end"
    if ($previous.Contains($marker)) {
        $pattern = '(?s)' + [regex]::Escape($marker) + '.*?' + [regex]::Escape($end)
        if (-not [regex]::IsMatch($previous, $pattern)) { throw 'AGENTS.md 调度区段缺少结束标记' }
        $next = [regex]::Replace($previous, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $block })
    } else {
        $next = $previous.TrimEnd() + "`r`n`r`n" + $block + "`r`n"
    }
    [System.IO.File]::WriteAllText($agents, $next, $utf8)
}

[pscustomobject]@{Plugin=$install; Desktop=$desktop; Node=$node; Jobs=$jobs; Backup=$backup; CodexInstalled=(-not $SkipCodex)}

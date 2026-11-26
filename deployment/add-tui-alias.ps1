param([Parameter(Mandatory)][string]$BackupDirectory)
$ErrorActionPreference = 'Stop'
$data = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$path = Join-Path $data 'profiles/dsh-tui/cordis.patch.yml'
if (-not (Test-Path -LiteralPath $path)) { throw '找不到现有 DSH TUI profile' }
$text = [IO.File]::ReadAllText($path)
if ($text -match '(?m)^ {6}linyun:') { return }
$provider = [regex]::new('(?m)^( {6})lingyun:[ \t]*(\r?\n)(?:(?!^(?: {0,6}\S))[^\n]*(?:\n|$))+')
$sections = $provider.Matches($text)
if ($sections.Count -ne 1 -or $sections[0].Value -notmatch 'deepseek-v4-1-flash-261017') {
    throw '无法确认 TUI 的 lingyun 模型配置位置'
}
$section = $sections[0]
$eol = $section.Groups[2].Value
$root = $section.Value -replace '(?m)^ {6}lingyun:[ \t]*', '      lingyun: &codex_dsh_lingyun'
$next = $text.Substring(0,$section.Index) + $root.TrimEnd("`r","`n") +
    $eol + '      linyun: *codex_dsh_lingyun' + $eol + $text.Substring($section.Index+$section.Length)
Copy-Item -LiteralPath $path -Destination (Join-Path $BackupDirectory 'tui-cordis.patch.yml')
$temp = "$path.codex-dsh.tmp"
[IO.File]::WriteAllText($temp, $next, [Text.UTF8Encoding]::new($false))
[IO.File]::Move($temp, $path, $true)

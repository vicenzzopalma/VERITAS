# Funções e caminhos comuns do ambiente reserva do VERITAS no Xeon (Fase 2). Dot-source: . .\standby-common.ps1
$ErrorActionPreference = 'Stop'
$BkRoot   = 'E:\VERITAS-BACKUP'
$SbRoot   = 'D:\VERITAS-STANDBY'
$SbRestore= Join-Path $SbRoot 'restore'                         # alvo do restic restore
$App      = Join-Path $SbRestore 'var\www\VERITAS'               # árvore do VERITAS restaurada
$SbState  = Join-Path $SbRoot 'state'
$SbLogs   = Join-Path $SbRoot 'logs'
$NodeDir  = Join-Path $SbRoot 'node'
$Restic   = Join-Path $BkRoot 'bin\restic.exe'
$Repo     = Join-Path $BkRoot 'repo'
$Scripts  = Join-Path $BkRoot 'scripts'
$Cfg      = Get-Content (Join-Path $BkRoot 'secrets\config.json') -Raw | ConvertFrom-Json
$env:RESTIC_PASSWORD_FILE = Join-Path $BkRoot 'secrets\restic.pass'
$env:RESTIC_CACHE_DIR     = Join-Path $BkRoot 'cache'
$env:PM2_HOME             = Join-Path $SbRoot 'pm2'
$env:Path                 = "$NodeDir;$env:Path"
$PromotedFlag = Join-Path $SbState 'PROMOVIDO.flag'              # existe = Xeon é o primário
$VpsIp = ($Cfg.vps_host -split '@')[-1]
$PublicUrl = 'https://veritas.realess.com.br'

function Invoke-Restic {
  # stderr de programa nativo vira exceção no PowerShell 5.1 com ErrorAction Stop: aqui fica local em Continue.
  $ErrorActionPreference = 'Continue'
  & $Restic @args 2>&1 | ForEach-Object { "$_" }
}

function SbLog([string]$m){
  $l = "{0:yyyy-MM-ddTHH:mm:ss} {1}" -f (Get-Date), $m
  Add-Content (Join-Path $SbLogs ("standby-{0:yyyyMMdd}.log" -f (Get-Date))) $l -Encoding UTF8
  [Console]::Out.WriteLine($l)
}

. (Join-Path $PSScriptRoot 'alert-common.ps1')
function Send-Ntfy([string]$title, [string]$msg, [string]$prio = 'high'){
  # Nome mantido por compatibilidade: o canal agora é WhatsApp (1722 -> 2539 via VPS) com ntfy de reserva.
  $sev = switch($prio){ 'urgent' { 'critico' } 'high' { 'aviso' } default { 'info' } }
  $canal = Send-VeritasAlert $title $msg $sev
  Add-Content (Join-Path $SbLogs 'ALERTAS.log') ("{0:o} [{1}] {2}: {3}" -f (Get-Date), $canal, $title, $msg) -Encoding UTF8
}

function Invoke-VpsVerb([string]$verb, [int]$timeoutSec = 30){
  # Usa a chave restrita do backup (forced command). Nunca recebe senha neste caminho.
  $o = Join-Path $SbState "vps-$($verb.Split(' ')[0]).out"; $empty = Join-Path $SbState 'empty.txt'; if(-not (Test-Path $empty)){ New-Item -ItemType File $empty -Force | Out-Null }
  $a = "-i `"$BkRoot\secrets\vps_backup_ed25519`" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes " +
       "-o UserKnownHostsFile=`"$BkRoot\secrets\known_hosts`" -o ConnectTimeout=10 $($Cfg.vps_host) $verb"
  $p = Start-Process "$env:WINDIR\System32\OpenSSH\ssh.exe" -ArgumentList $a -WindowStyle Hidden -PassThru -RedirectStandardOutput $o -RedirectStandardError "$o.err" -RedirectStandardInput $empty
  $null = $p.Handle
  if(-not $p.WaitForExit($timeoutSec * 1000)){ Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; return @{ ok = $false; rc = 124; out = '' } }
  @{ ok = ($p.ExitCode -eq 0); rc = $p.ExitCode; out = ((Get-Content $o -Raw -ErrorAction SilentlyContinue) + '').Trim() }
}

function Test-Vps {
  # Retorna o estado da VPS visto do Xeon, por 3 caminhos independentes.
  $r = [ordered]@{ utc = (Get-Date).ToUniversalTime().ToString('o') }
  try { $resp = Invoke-WebRequest $PublicUrl -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 2; $r.https = [int]$resp.StatusCode } catch { $r.https = if($_.Exception.Response){ [int]$_.Exception.Response.StatusCode } else { 0 } }
  try { $c = New-Object Net.Sockets.TcpClient; $iar = $c.BeginConnect($VpsIp, 22, $null, $null); $r.tcp22 = $iar.AsyncWaitHandle.WaitOne(8000) -and $c.Connected; $c.Close() } catch { $r.tcp22 = $false }
  $fc = if($r.tcp22){ Invoke-VpsVerb 'fence-check' 25 } else { @{ ok = $false; out = '' } }
  $r.ssh = $fc.ok
  $r.backend = if($fc.ok){ $fc.out } else { 'desconhecido' }      # online | stopped | absent | desconhecido
  try { $null = Invoke-WebRequest 'https://www.google.com/generate_204' -UseBasicParsing -TimeoutSec 10; $r.internet = $true } catch { $r.internet = $false }
  [pscustomobject]$r
}

function Restore-LatestDb([string]$snapshot = 'latest'){
  # Bancos do último snapshot (db ou full, o mais novo) para dentro da árvore do reserva.
  $tmp = Join-Path $SbRoot 'db-restore'
  if(Test-Path $tmp){ Remove-Item $tmp -Recurse -Force }
  Invoke-Restic -r $Repo restore $snapshot --host veritas-vps --target $tmp --include /var/backups/veritas-snap 2>&1 | Select-Object -Last 1 | ForEach-Object { SbLog "  $_" }
  if($LASTEXITCODE -ne 0){ throw "restore db rc=$LASTEXITCODE" }
  $s = Join-Path $tmp 'var\backups\veritas-snap'
  $m = Get-Content (Join-Path $s 'manifest.json') -Raw | ConvertFrom-Json
  $map = @{ 'whaticket.sqlite' = "$App\backend\whaticket.sqlite"; 'celulares-database.sqlite' = "$App\Gestão de celulares\database.sqlite"; 'celulares-sessions.sqlite' = "$App\Gestão de celulares\sessions.sqlite" }
  foreach($k in $map.Keys){
    $dst = $map[$k]
    Remove-Item "$dst-wal", "$dst-shm" -ErrorAction SilentlyContinue
    Copy-Item (Join-Path $s "db\$k") $dst -Force
  }
  # .env restaurados do snapshot dos bancos (mais novos que o full)
  Get-ChildItem (Join-Path $s 'env') -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring((Join-Path $s 'env').Length + 1)
    $dst = Join-Path $SbRestore $rel
    New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null
    Copy-Item $_.FullName $dst -Force
  }
  Remove-Item $tmp -Recurse -Force
  SbLog "bancos restaurados do snapshot de $($m.utc): $($m.snapshot_counts | ConvertTo-Json -Compress)"
  $m
}

function Get-Pm2 { Join-Path $NodeDir 'pm2.cmd' }
function Invoke-Pm2 {
  # pm2 escreve avisos no stderr; com ErrorAction Stop o PowerShell 5.1 os transforma em exceção.
  $ErrorActionPreference = 'Continue'
  & (Get-Pm2) @args 2>&1 | ForEach-Object { "$_" }
}

function Get-Pm2List {
  # pm2 jlist pode imprimir avisos antes do JSON; pega só a linha JSON.
  # (o JSON completo tem chaves de ambiente que só diferem na caixa, que o PowerShell 5.1 não aceita; o node resume)
  $js = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const l=s.split(/\r?\n/).filter(x=>x.trim().startsWith('[')).pop()||'[]';console.log(JSON.stringify(JSON.parse(l).map(p=>({name:p.name,status:p.pm2_env.status,memory:(p.monit||{}).memory||0}))))})"
  $ErrorActionPreference = 'Continue'
  $o = & (Get-Pm2) jlist 2>$null | & (Join-Path $NodeDir 'node.exe') -e $js
  if($o){ @($o | ConvertFrom-Json) } else { @() }
}

function Invoke-AsTask([string]$script, [string[]]$flags, [string]$taskName){
  # Processos iniciados numa sessão SSH do Windows morrem quando ela fecha. Este helper roda o script
  # como tarefa agendada (S4U, mesmo usuário), acompanha o log e devolve quando a tarefa termina.
  $argl = @('-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$script`"",'-Detached') + $flags
  $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ($argl -join ' ')
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  Register-ScheduledTask -TaskName $taskName -Action $act -Principal (New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Highest) `
    -Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 3) -MultipleInstances IgnoreNew) -Force | Out-Null
  $log = Join-Path $SbLogs ("standby-{0:yyyyMMdd}.log" -f (Get-Date)); $start = if(Test-Path $log){ @(Get-Content $log).Count } else { 0 }
  Start-ScheduledTask $taskName; Start-Sleep 2
  do {
    Start-Sleep 3
    if(Test-Path $log){ $lines = @(Get-Content $log); if($lines.Count -gt $start){ $lines[$start..($lines.Count-1)] | ForEach-Object { [Console]::Out.WriteLine($_) }; $start = $lines.Count } }
  } while((Get-ScheduledTask $taskName).State -eq 'Running')
  $res = (Get-ScheduledTask $taskName | Get-ScheduledTaskInfo).LastTaskResult
  [Console]::Out.WriteLine("(tarefa '$taskName' terminou com código $res)")
}

function Get-ProdGitHead {
  # git HEAD da produção no snapshot de bancos mais novo (manifest.json), sem restaurar nada.
  $j = Invoke-Restic -r $Repo dump latest --host veritas-vps /var/backups/veritas-snap/manifest.json
  try { (($j -join "`n") | ConvertFrom-Json).git_head } catch { $null }
}

function Get-TreeGitHead {
  # git HEAD da árvore restaurada no reserva.
  $g = Join-Path $App '.git'
  if(-not (Test-Path "$g\HEAD")){ return $null }
  $h = (Get-Content "$g\HEAD" -Raw).Trim()
  if($h -notmatch '^ref: (.+)$'){ return $h }
  $ref = $Matches[1]
  if(Test-Path "$g\$ref"){ return (Get-Content "$g\$ref" -Raw).Trim() }
  $pk = Select-String -Path "$g\packed-refs" -Pattern " $([regex]::Escape($ref))$" -ErrorAction SilentlyContinue | Select-Object -First 1
  if($pk){ ($pk.Line -split ' ')[0] } else { $null }
}

function Restore-Media {
  # Mídias novas do último full (backend/public), só as mais novas que as locais. Seguro com o reserva no ar:
  # mídia só é acrescentada. Usado depois da promoção rápida.
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Invoke-Restic -r $Repo restore latest --host veritas-vps --tag full --target $SbRestore `
    --include /var/www/VERITAS/backend/public --overwrite if-newer | Select-Object -Last 2 | ForEach-Object { SbLog "  $_" }
  SbLog ("mídias: restic rc=$LASTEXITCODE em {0:N0}s" -f $sw.Elapsed.TotalSeconds)
}

function Get-LatestDbSnapUtc {
  # Data (UTC) do snapshot mais novo com os bancos da VPS (tag db ou full).
  # o restic dá 9 casas de fração de segundo; o .NET aceita 7
  $j = Invoke-Restic -r $Repo snapshots --host veritas-vps --latest 1 --json
  # (no PowerShell 5.1 o array do JSON chega como um item só: .time enumera os membros)
  try { $times = @((($j -join "`n") | ConvertFrom-Json).time); ($times | ForEach-Object { [datetime]::Parse(($_ -replace '(\.\d{7})\d+', '$1')).ToUniversalTime() } | Sort-Object | Select-Object -Last 1) } catch { $null }
}


<#
  VERITAS: backup puxado pelo Xeon (Fase 1).

  Roda pela tarefa agendada "VERITAS Backup" a cada 15 min como o usuário do serviço.
  Fluxo de cada execução:
    1. sobe o rest-server local em 127.0.0.1:8765 em modo append-only (a VPS só consegue
       ACRESCENTAR snapshots, nunca apagar: proteção contra VPS comprometida/ransomware);
    2. abre SSH para a VPS com túnel reverso 127.0.0.1:47865 -> rest-server e manda a senha
       do repositório pelo stdin; a chave do Xeon é forced command (só roda o script de backup);
    3. modo "db" (bancos SQLite + .env, a cada 15 min) ou "full" (tudo, de hora em hora);
    4. uma vez por dia (madrugada) faz retenção (forget/prune) e verificação (check) local;
    5. avisa se falhar ou se o último backup estiver velho.

  Nada de segredo vai para log: a senha só trafega pelo stdin do ssh; a saída do restic não a contém.
#>
param(
  [ValidateSet('auto','db','full','maintenance','alert-test','xeon')][string]$Mode = 'auto'
)
$ErrorActionPreference = 'Stop'
$Root    = 'E:\VERITAS-BACKUP'
$Bin     = Join-Path $Root 'bin'
$Repo    = Join-Path $Root 'repo'
$Sec     = Join-Path $Root 'secrets'
$State   = Join-Path $Root 'state'
$Logs    = Join-Path $Root 'logs'
$Restic  = Join-Path $Bin 'restic.exe'
$Rest    = Join-Path $Bin 'rest-server.exe'
$PassFile= Join-Path $Sec 'restic.pass'
$Key     = Join-Path $Sec 'vps_backup_ed25519'
$KnownH  = Join-Path $Sec 'known_hosts'
$Cfg     = Get-Content (Join-Path $Sec 'config.json') -Raw | ConvertFrom-Json
$VpsHost = $Cfg.vps_host          # ex.: root@187.77.243.224
$env:RESTIC_CACHE_DIR = Join-Path $Root 'cache'
$env:RESTIC_PASSWORD_FILE = $PassFile

$LogFile = Join-Path $Logs ("backup-{0:yyyyMMdd}.log" -f (Get-Date))
function Log([string]$m){ $l = "{0:yyyy-MM-ddTHH:mm:ss} [{1}] {2}" -f (Get-Date), $Mode, $m; Add-Content -Path $LogFile -Value $l -Encoding UTF8; [Console]::Out.WriteLine($l) }

function Get-Stamp([string]$name){ $p = Join-Path $State "$name.txt"; if(Test-Path $p){ [datetime]::Parse((Get-Content $p -Raw).Trim()).ToUniversalTime() } else { [datetime]::MinValue } }
function Set-Stamp([string]$name){ (Get-Date).ToUniversalTime().ToString('o') | Set-Content (Join-Path $State "$name.txt") -Encoding ASCII }

. (Join-Path $PSScriptRoot 'alert-common.ps1')
function Send-Alert([string]$kind, [string]$msg){
  # Canal: WhatsApp 1722 -> 2539 via VPS; reserva ntfy (ver alert-common.ps1). Sem segredo no texto.
  # Limite de 1 aviso por tipo por hora.
  $last = Get-Stamp "alert-$kind"
  if(((Get-Date).ToUniversalTime() - $last).TotalMinutes -lt 60){ Log "alerta '$kind' suprimido (enviado há < 1h)"; return }
  $sev = if($kind -eq 'teste'){ 'teste' } else { 'aviso' }
  $canal = Send-VeritasAlert "VERITAS backup: $kind" $msg $sev
  Log "alerta '$kind' enviado por $canal"
  Set-Stamp "alert-$kind"
}

function Write-Status([hashtable]$extra){
  $s = [ordered]@{
    updated_utc = (Get-Date).ToUniversalTime().ToString('o')
    last_db_ok_utc = (Get-Stamp 'last_db').ToString('o')
    last_full_ok_utc = (Get-Stamp 'last_full').ToString('o')
    last_maintenance_ok_utc = (Get-Stamp 'last_maintenance').ToString('o')
    last_restore_test_ok_utc = (Get-Stamp 'last_restore_test').ToString('o')
  }
  foreach($k in $extra.Keys){ $s[$k] = $extra[$k] }
  $s | ConvertTo-Json | Set-Content (Join-Path $State 'status.json') -Encoding UTF8
}

function Test-Staleness {
  $now = (Get-Date).ToUniversalTime()
  # Sem carimbo (nenhum backup ok ainda) a idade seria a de 01/01/0001: o texto diz "nunca".
  foreach($c in @(@('last_db','bancos-velhos','dos bancos',$Cfg.max_db_age_min), @('last_full','arquivos-velhos','completo',$Cfg.max_full_age_min))){
    $st = Get-Stamp $c[0]
    if($st -eq [datetime]::MinValue){ Send-Alert $c[1] ("Nenhum backup {0} do VERITAS concluído até agora (limite {1} min)." -f $c[2], $c[3]); continue }
    $age = ($now - $st).TotalMinutes
    if($age -gt $c[3]){ Send-Alert $c[1] ("Último backup {0} do VERITAS tem {1:N0} min (limite {2})." -f $c[2], $age, $c[3]) }
  }
}

function Invoke-Remote([string]$verb){
  # Sobe o rest-server só durante a execução, append-only, preso no loopback.
  $rsLog = Join-Path $Logs 'rest-server.log'
  $rs = Start-Process -FilePath $Rest -ArgumentList @('--path', $Repo, '--listen', '127.0.0.1:8765', '--append-only', '--no-auth') `
        -WindowStyle Hidden -PassThru -RedirectStandardError $rsLog -RedirectStandardOutput "$rsLog.out"
  try {
    $ok = $false
    for($i=0; $i -lt 30 -and -not $ok; $i++){ Start-Sleep -Milliseconds 300; $ok = (Test-NetConnection 127.0.0.1 -Port 8765 -InformationLevel Quiet -WarningAction SilentlyContinue) }
    if(-not $ok){ throw 'rest-server não subiu' }
    $sshArgs = "-i `"$Key`" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=`"$KnownH`" " +
               "-o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=4 -o ConnectTimeout=20 " +
               "-R 127.0.0.1:47865:127.0.0.1:8765 $VpsHost $verb"
    $out = Join-Path $State "last-$verb.out"; $err = "$out.err"
    # stdin = arquivo da senha (nunca na linha de comando).
    $p = Start-Process -FilePath "$env:WINDIR\System32\OpenSSH\ssh.exe" -ArgumentList $sshArgs -WindowStyle Hidden -PassThru `
         -RedirectStandardInput $PassFile -RedirectStandardOutput $out -RedirectStandardError $err
    $null = $p.Handle  # garante ExitCode
    $limit = if($verb -eq 'full'){ 330 } else { 12 }   # minutos
    $t0 = Get-Date; $rc = $null; $markAt = $null
    # Watchdog: o ssh do Windows às vezes não fecha depois do fim do script remoto (canal do túnel -R).
    # O script remoto imprime "fim <verbo> rc=N"; 20 s depois desse marcador o ssh é encerrado e vale o N.
    while(-not $p.HasExited){
      Start-Sleep -Seconds 2
      $m = Select-String -Path $out -Pattern "fim $verb rc=(\d+)" -ErrorAction SilentlyContinue | Select-Object -Last 1
      if($m){ if(-not $markAt){ $markAt = Get-Date } elseif(((Get-Date) - $markAt).TotalSeconds -ge 20){ $rc = [int]$m.Matches[0].Groups[1].Value; Stop-Process -Id $p.Id -Force; Log "ssh encerrado pelo watchdog após o marcador (rc remoto=$rc)"; break } }
      if(((Get-Date) - $t0).TotalMinutes -ge $limit){ Stop-Process -Id $p.Id -Force; Log "TIMEOUT de $limit min"; $rc = 124; break }
    }
    if($null -eq $rc){ $p.WaitForExit(); $rc = $p.ExitCode }
    Get-Content $out, $err -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -and $_ -notmatch 'post-quantum|store now, decrypt|openssh.com/pq' } | ForEach-Object { Log "  vps: $_" }
    return $rc
  } finally {
    if($rs -and -not $rs.HasExited){ Stop-Process -Id $rs.Id -Force }
  }
}

function Invoke-Restic {
  $ErrorActionPreference = 'Continue'
  & $Restic @args 2>&1 | ForEach-Object { "$_" }
}

function Invoke-Maintenance {
  Log 'manutenção: retenção (forget/prune)'
  Invoke-Restic -r $Repo forget --host veritas-vps --tag db   --group-by 'host,tags' --keep-within 24h --keep-daily 30 --keep-weekly 13 --prune --max-unused 10% | Select-Object -Last 3 | ForEach-Object { Log "  $_" }
  if($LASTEXITCODE -ne 0){ throw "forget db rc=$LASTEXITCODE" }
  Invoke-Restic -r $Repo forget --host veritas-vps --tag full --group-by 'host,tags' --keep-hourly 24 --keep-daily 30 --keep-weekly 13 --prune --max-unused 10% | Select-Object -Last 3 | ForEach-Object { Log "  $_" }
  if($LASTEXITCODE -ne 0){ throw "forget full rc=$LASTEXITCODE" }
  $checkArgs = @('-r', $Repo, 'check')
  if((Get-Date).DayOfWeek -eq 'Sunday'){ $checkArgs += '--read-data-subset=10%' }  # semanal: relê 10% dos dados
  Log "manutenção: restic $($checkArgs[2..($checkArgs.Count-1)] -join ' ')"
  Invoke-Restic @checkArgs | Select-Object -Last 3 | ForEach-Object { Log "  $_" }
  if($LASTEXITCODE -ne 0){ throw "check rc=$LASTEXITCODE" }
  Set-Stamp 'last_maintenance'
}

# ---- execução única (impede sobreposição de tarefas) ----
if($Mode -eq 'alert-test'){ Send-Alert 'teste' 'TESTE do Xeon: canal de alerta do backup do VERITAS (nenhuma ação necessária).'; exit 0 }
$mutex = New-Object System.Threading.Mutex($false, 'Global\VERITAS-Backup')
if(-not $mutex.WaitOne(0)){ Log 'outra execução em andamento, saindo'; exit 0 }
try {
  if((Test-Path 'D:\VERITAS-STANDBY\state\PROMOVIDO.flag') -and $Mode -eq 'auto'){
    # Xeon é o primário: protege os dados gerados AQUI (bancos do reserva + mídias) no mesmo repositório.
    $Mode = 'xeon'
    Log 'início (xeon promovido: backup local do reserva)'
    $app = 'D:\VERITAS-STANDBY\restore\var\www\VERITAS'; $snap = Join-Path $Root 'xeon-snap'
    New-Item -ItemType Directory -Force $snap | Out-Null
    $py = (Get-Command python.exe).Source
    foreach($p in @(@("$app\backend\whaticket.sqlite", 'whaticket.sqlite'), @("$app\Gestão de celulares\database.sqlite", 'celulares-database.sqlite'))){
      & $py -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()" $p[0] (Join-Path $snap $p[1])
    }
    # Só os bancos: reler os 19 GB de mídias levava mais de 20 min num Xeon de 4 GB e, pelo mutex, travava os
    # backups seguintes (teste de 14/12). As mídias novas da promoção vão no tar do failback.
    Invoke-Restic -r $Repo backup --host veritas-xeon --tag xeon $snap | Select-Object -Last 2 | ForEach-Object { Log "  $_" }
    if($LASTEXITCODE -eq 0){ Set-Stamp 'last_db'; Set-Stamp 'last_full'; Log 'ok (xeon)' } else { Send-Alert 'falha' "Backup local do Xeon promovido falhou (rc=$LASTEXITCODE)." }
    Write-Status @{ last_mode = 'xeon' }; exit 0
  }
  if($Mode -eq 'auto'){
    $Mode = 'db'
    if(((Get-Date).ToUniversalTime() - (Get-Stamp 'last_full')).TotalMinutes -ge 55){ $Mode = 'full' }
  }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  if($Mode -in 'db','full'){
    Log "início ($Mode)"
    $rc = Invoke-Remote $Mode
    if($rc -eq 0){
      Set-Stamp 'last_db'; if($Mode -eq 'full'){ Set-Stamp 'last_full' }
      Log ("ok ({0:N0}s)" -f $sw.Elapsed.TotalSeconds)
      Remove-Item (Join-Path $State 'fail-count.txt') -ErrorAction SilentlyContinue
    } else {
      $fc = 1; $fp = Join-Path $State 'fail-count.txt'; if(Test-Path $fp){ $fc = 1 + [int](Get-Content $fp) }; $fc | Set-Content $fp
      Log "FALHOU rc=$rc (falhas seguidas: $fc)"
      if($fc -ge 2){ Send-Alert 'falha' "Backup '$Mode' do VERITAS falhou $fc vezes seguidas (rc=$rc). Ver E:\VERITAS-BACKUP\logs no Xeon." }
    }
  }
  # Manutenção diária entre 03:00 e 05:59, ou forçada.
  $h = (Get-Date).Hour
  if($Mode -eq 'maintenance' -or ($h -ge 3 -and $h -lt 6 -and ((Get-Date).ToUniversalTime() - (Get-Stamp 'last_maintenance')).TotalHours -ge 20)){
    try { Invoke-Maintenance } catch { Log "manutenção FALHOU: $($_.Exception.Message)"; Send-Alert 'verificacao' "Retenção/verificação do repositório de backup do VERITAS falhou: $($_.Exception.Message)" }
  }
  Test-Staleness
  Write-Status @{ last_mode = $Mode; last_run_seconds = [int]$sw.Elapsed.TotalSeconds }
} catch {
  Log "ERRO: $($_.Exception.Message)"
  Send-Alert 'erro' "Erro no backup do VERITAS: $($_.Exception.Message)"
  exit 1
} finally {
  $mutex.ReleaseMutex()
  # Logs: mantém 60 dias
  Get-ChildItem $Logs -Filter 'backup-*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-60) } | Remove-Item -ErrorAction SilentlyContinue
}

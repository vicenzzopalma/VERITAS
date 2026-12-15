<#
  VOLTA para a VPS depois de uma promoção. Leva o que mudou no Xeon (bancos e mídias novas) sem perder mensagens.
  Precisa de uma chave SSH de administrador da VPS (a chave do backup é restrita e não serve):
    powershell -File E:\VERITAS-BACKUP\scripts\failback.ps1 -AdminKey C:\caminho\chave_admin [-Executar]
  Sem -Executar só mostra o plano e confere os pré-requisitos.

  Passos:
    1. confere: Xeon promovido; VPS acessível; veritas-backend da VPS PARADO (se estiver online, aborta);
    2. para o reserva do Xeon (a partir daqui ninguém atende: janela de poucos minutos; o WhatsApp
       guarda as mensagens que chegarem e entrega quando a VPS reconectar);
    3. snapshot consistente dos bancos do Xeon (API de backup do SQLite) + tar das mídias criadas desde a promoção;
    4. envia para a VPS em /root/veritas-failback/<data>/ junto com o apply.sh, que confere os sha256, guarda os
       bancos atuais da VPS em vps-antes/, coloca os do Xeon no lugar (mesmo dono e modo) e extrai as mídias novas;
    5. sobe crm-celulares, veritas-backend e veritas-sync-agent na VPS (pm2 start, nada de restart all) e acompanha
       a contagem CONNECTED;
    6. remove o PROMOVIDO.flag. Se o DNS tiver sido mudado, voltar para 187.77.243.224.

  Os comandos da VPS vão num arquivo (apply.sh) e não pela linha de comando do ssh: o PowerShell 5.1 tira as aspas
  internas dos argumentos de programas nativos e "Gestão de celulares" tem espaço e acento.

  Promoção SEM WhatsApp (só consulta): a VPS continuou sendo a dona das sessões e dos bancos. Nesse caso a
  volta só para o reserva, garante os processos da VPS de pé e apaga o flag; os bancos da VPS NÃO são trocados
  (trocar perderia as mensagens que a VPS recebeu no período). Para forçar a troca mesmo assim: -LevarBancosDoXeon.
#>
param([Parameter(Mandatory)][string]$AdminKey, [switch]$Executar, [switch]$LevarBancosDoXeon, [int]$EsperarConnected = 0)
. (Join-Path $PSScriptRoot 'standby-common.ps1')
$py = (Get-Command python.exe).Source
$ssh = "$env:WINDIR\System32\OpenSSH\ssh.exe"; $scp = "$env:WINDIR\System32\OpenSSH\scp.exe"
$sshO = @('-i', $AdminKey, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$BkRoot\secrets\known_hosts")
$utf8 = New-Object Text.UTF8Encoding($false)
function Vps([string]$cmd, [int]$timeoutSec = 300, [string]$marker = ''){
  # O ssh do Windows às vezes não fecha depois do fim do comando remoto (visto no teste de 14/12: o apply.sh
  # terminou e o ssh ficou preso). Roda com tempo limite; se o marcador apareceu na saída, vale como sucesso.
  $o = Join-Path $SbState ("vps-{0}.out" -f [guid]::NewGuid().ToString('N')); $empty = Join-Path $SbState 'empty.txt'
  if(-not (Test-Path $empty)){ New-Item -ItemType File $empty -Force | Out-Null }
  $argl = (($sshO + @('-o', 'ServerAliveInterval=15', $Cfg.vps_host)) | ForEach-Object { if($_ -match '\s'){ "`"$_`"" } else { $_ } }) -join ' '
  $p = Start-Process $ssh -ArgumentList "$argl $cmd" -WindowStyle Hidden -PassThru -RedirectStandardOutput $o -RedirectStandardError "$o.err" -RedirectStandardInput $empty
  $null = $p.Handle
  $t0 = Get-Date; $rc = $null
  while(-not $p.HasExited){
    Start-Sleep 2
    if($marker -and (Select-String -Path $o -SimpleMatch $marker -Quiet -ErrorAction SilentlyContinue)){ Start-Sleep 5; if(-not $p.HasExited){ Stop-Process -Id $p.Id -Force; $rc = 0; SbLog "  (ssh encerrado após o marcador '$marker')" }; break }
    if(((Get-Date) - $t0).TotalSeconds -ge $timeoutSec){ Stop-Process -Id $p.Id -Force; $rc = 124; break }
  }
  if($null -eq $rc){ $p.WaitForExit(); $rc = $p.ExitCode }
  $out = @(Get-Content $o, "$o.err" -ErrorAction SilentlyContinue | Where-Object { $_ -and $_ -notmatch 'post-quantum|store now, decrypt|openssh.com/pq' })
  Remove-Item $o, "$o.err" -ErrorAction SilentlyContinue
  $out | ForEach-Object { SbLog "  vps: $_" }
  if($rc -ne 0){ throw "VPS: '$cmd' rc=$rc" }
  $out
}
function Send-File([string]$local, [string]$remote){
  $ErrorActionPreference = 'Continue'
  & $scp @sshO -q -r $local "$($Cfg.vps_host):$remote" 2>&1 | Out-Null
  if($LASTEXITCODE -ne 0){ throw "scp $local rc=$LASTEXITCODE" }
}
function Get-VpsBackend { $r = Invoke-VpsVerb 'fence-check' 30; if($r.ok){ $r.out } else { 'desconhecido' } }

if(-not (Test-Path $PromotedFlag)){ throw 'O Xeon não está promovido: nada a voltar.' }
$prom = Get-Content $PromotedFlag -Raw | ConvertFrom-Json
$state = Get-VpsBackend
SbLog "FAILBACK: promovido em $($prom.utc) (WhatsApp=$($prom.whatsapp)); backend da VPS = $state"
$sw = [Diagnostics.Stopwatch]::StartNew()
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

if(-not $prom.whatsapp -and -not $LevarBancosDoXeon){
  SbLog 'promoção foi SEM WhatsApp: a VPS seguiu como primária. Volta = parar o reserva, garantir os processos da VPS e apagar o flag (bancos da VPS mantidos).'
  if(-not $Executar){ SbLog 'simulação: nada foi alterado. Rode de novo com -Executar.'; exit 0 }
  & (Join-Path $PSScriptRoot 'standby-run.ps1') -Action stop
  if($state -ne 'online'){ Vps 'pm2 start crm-celulares veritas-backend veritas-sync-agent' | Out-Null }
  Remove-Item $PromotedFlag, (Join-Path $SbState 'whatsapp-on.txt') -Force -ErrorAction SilentlyContinue
  Send-Ntfy 'VERITAS: reserva desligado' 'O Xeon deixou de ser primário (promoção era só consulta). A VPS segue normal.' 'default'
  exit 0
}

if($state -eq 'online'){ throw 'O veritas-backend da VPS está ONLINE: pare-o antes (pm2 stop veritas-backend veritas-sync-agent crm-celulares) para não haver split-brain.' }
if($state -eq 'desconhecido'){ throw 'A VPS não respondeu ao fence-check: sem como voltar agora.' }
$since = [datetime]::Parse($prom.utc).ToLocalTime().AddMinutes(-30)   # margem: mídias desde 30 min antes da promoção
$media = @(Get-ChildItem "$App\backend\public" -Recurse -File | Where-Object { $_.LastWriteTime -ge $since })
SbLog ("plano: levar whaticket.sqlite, bancos do CRM e {0} mídias novas ({1:N1} MB)" -f $media.Count, (($media | Measure-Object Length -Sum).Sum / 1MB))
if(-not $Executar){ SbLog 'simulação: nada foi alterado. Rode de novo com -Executar.'; exit 0 }

# 2) para o reserva e tudo que disputa disco/RAM com o snapshot (no teste de 14/12 o restore de mídias da
#    promoção e o backup local do Xeon deixaram o snapshot parado por 12 min num Xeon de 4 GB)
$stg = Join-Path $SbRoot "failback\$stamp"; New-Item -ItemType Directory -Force "$stg\db" | Out-Null
Stop-ScheduledTask 'VERITAS Promover (execucao)' -ErrorAction SilentlyContinue
Stop-ScheduledTask 'VERITAS Backup' -ErrorAction SilentlyContinue
Get-Process restic -ErrorAction SilentlyContinue | Stop-Process -Force
& (Join-Path $PSScriptRoot 'standby-run.ps1') -Action stop

# 3) snapshot consistente dos bancos do Xeon + sha256
$pairs = [ordered]@{ 'whaticket.sqlite' = "$App\backend\whaticket.sqlite"; 'celulares-database.sqlite' = "$App\Gestão de celulares\database.sqlite"; 'celulares-sessions.sqlite' = "$App\Gestão de celulares\sessions.sqlite" }
$shaLines = @()
foreach($k in $pairs.Keys){
  $dst = Join-Path "$stg\db" $k
  & $py -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); assert d.execute('pragma quick_check').fetchone()[0]=='ok'; d.execute('pragma journal_mode=delete'); d.close(); s.close()" $pairs[$k] $dst
  if($LASTEXITCODE -ne 0){ throw "snapshot falhou: $($pairs[$k])" }
  $shaLines += ('{0}  db/{1}' -f (Get-FileHash $dst -Algorithm SHA256).Hash.ToLower(), $k)
}
[IO.File]::WriteAllText("$stg\db.sha256", (($shaLines -join "`n") + "`n"), $utf8)
# compacta para o envio (SQLite comprime bem; o upload do escritório é o gargalo)
Push-Location $stg; try { tar -czf db.tgz db } finally { Pop-Location }
if($LASTEXITCODE -ne 0){ throw 'tar dos bancos falhou' }
$hasMedia = $media.Count -gt 0
if($hasMedia){
  $list = Join-Path $stg 'media.txt'
  [IO.File]::WriteAllText($list, (($media | ForEach-Object { $_.FullName.Substring("$App\backend\public\".Length).Replace('\','/') }) -join "`n") + "`n", $utf8)
  Push-Location "$App\backend\public"; try { tar -czf "$stg\media-novas.tgz" -T $list } finally { Pop-Location }
  if($LASTEXITCODE -ne 0){ throw 'tar das mídias falhou' }
}

# 4) script de aplicação na VPS (LF, UTF-8 sem BOM)
$apply = @'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
B=/var/www/VERITAS/backend
C="/var/www/VERITAS/Gestão de celulares"
count() { python3 -c 'import sqlite3;c=sqlite3.connect("file:/var/www/VERITAS/backend/whaticket.sqlite?mode=ro",uri=True,timeout=30);print(c.execute("select count(*) from Whatsapps where status=?",("CONNECTED",)).fetchone()[0])'; }
backend_status() { pm2 jlist 2>/dev/null | python3 -c 'import sys,json;p={x["name"]:x["pm2_env"]["status"] for x in json.load(sys.stdin)};print(p.get("veritas-backend","absent"))'; }
[ "$(backend_status)" = online ] && { echo "ABORTADO: veritas-backend online"; exit 10; }
tar -xzf db.tgz
sha256sum -c --quiet db.sha256
echo "CONNECTED no banco da VPS antes da troca: $(count)"
pm2 stop crm-celulares veritas-sync-agent veritas-backend >/dev/null 2>&1 || true
mkdir -p vps-antes
for f in whaticket.sqlite whaticket.sqlite-wal whaticket.sqlite-shm; do [ -f "$B/$f" ] && cp -p "$B/$f" vps-antes/; done
for f in database.sqlite database.sqlite-wal database.sqlite-shm sessions.sqlite sessions.sqlite-wal sessions.sqlite-shm; do [ -f "$C/$f" ] && cp -p "$C/$f" "vps-antes/celulares-$f"; done
put() { # $1=origem $2=destino: troca atômica com o mesmo dono e modo do original
  local ref="$2"; [ -f "$ref" ] || ref="$1"
  cp "$1" "$2.failback-new"; chown --reference="$ref" "$2.failback-new"; chmod --reference="$ref" "$2.failback-new"
  rm -f "$2-wal" "$2-shm"; mv -f "$2.failback-new" "$2"
}
put db/whaticket.sqlite "$B/whaticket.sqlite"
put db/celulares-database.sqlite "$C/database.sqlite"
put db/celulares-sessions.sqlite "$C/sessions.sqlite"
[ -f media-novas.tgz ] && tar -xzf media-novas.tgz -C "$B/public"
echo bancos-trocados
pm2 start crm-celulares veritas-backend veritas-sync-agent </dev/null >/dev/null 2>&1
echo processos-iniciados
'@
[IO.File]::WriteAllText("$stg\apply.sh", ($apply -replace "`r`n", "`n"), $utf8)

SbLog 'enviando para a VPS'
$rdir = "/root/veritas-failback/$stamp"
Vps "mkdir -p $rdir" | Out-Null
$t0 = Get-Date; Send-File "$stg\db.tgz" "$rdir/db.tgz"; SbLog ("bancos enviados ({0:N0} MB) em {1:N0}s" -f ((Get-Item "$stg\db.tgz").Length/1MB), ((Get-Date)-$t0).TotalSeconds)
Send-File "$stg\db.sha256" "$rdir/db.sha256"
Send-File "$stg\apply.sh" "$rdir/apply.sh"
if($hasMedia){ Send-File "$stg\media-novas.tgz" "$rdir/media-novas.tgz" }
Vps "bash $rdir/apply.sh" 600 'processos-iniciados' | Out-Null
SbLog ("bancos trocados e processos iniciados em {0:N0}s" -f $sw.Elapsed.TotalSeconds)

# 5) acompanha a reconexão (CONNECTED) pela chave restrita (verbo counts)
$target = if($EsperarConnected -gt 0){ $EsperarConnected } else { 0 }
$last = $null
for($i = 0; $i -lt 30; $i++){
  Start-Sleep 10
  $c = Invoke-VpsVerb 'counts' 40
  try { $last = ($c.out | ConvertFrom-Json).connected } catch {}
  if($target -gt 0 -and $last -ge $target){ break }
  if($target -eq 0 -and $i -ge 6){ break }
}
SbLog "CONNECTED na VPS depois da volta: $last (alvo $target)"
Remove-Item $PromotedFlag, (Join-Path $SbState 'whatsapp-on.txt') -Force -ErrorAction SilentlyContinue
SbLog ("FAILBACK concluído em {0:N0}s. Bancos anteriores da VPS guardados em $rdir/vps-antes" -f $sw.Elapsed.TotalSeconds)
Send-Ntfy 'VERITAS: volta para a VPS concluída' "A VPS voltou a ser o primário com os dados do período no Xeon (CONNECTED=$last). Se o DNS foi alterado, volte-o para a VPS." 'default'

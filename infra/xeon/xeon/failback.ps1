<#
  VOLTA para a VPS depois de uma promoção. Leva o que mudou no Xeon (bancos e mídias novas) sem perder mensagens.
  Precisa de uma chave SSH de administrador da VPS (a chave do backup é restrita e não serve):
    powershell -File E:\VERITAS-BACKUP\scripts\failback.ps1 -AdminKey C:\caminho\veritas_vps [-Executar]
  Sem -Executar só mostra o plano e confere os pré-requisitos.

  Passos:
    1. confere: Xeon promovido; VPS acessível; veritas-backend da VPS PARADO (se estiver online, aborta);
    2. para o reserva do Xeon (a partir daqui ninguém atende: janela de poucos minutos; o WhatsApp
       guarda as mensagens que chegarem e entrega quando a VPS reconectar);
    3. snapshot consistente dos bancos do Xeon (API de backup do SQLite) + tar das mídias criadas desde a promoção;
    4. envia para a VPS em /root/veritas-failback/<data>/, guarda os bancos atuais da VPS em vps-antes/ e
       coloca os do Xeon no lugar; extrai as mídias novas em backend/public;
    5. sobe veritas-backend e veritas-sync-agent na VPS (pm2 start, nada de restart all) e conta CONNECTED;
    6. remove o PROMOVIDO.flag e para o túnel. Se o DNS tiver sido mudado, voltar para 187.77.243.224.

  Promoção SEM WhatsApp (só consulta): a VPS continuou sendo a dona das sessões e dos bancos. Nesse caso a
  volta só para o reserva e apaga o flag; os bancos da VPS NÃO são trocados (trocar perderia as mensagens que
  a VPS recebeu no período). Para forçar a troca mesmo assim: -LevarBancosDoXeon.
  O crm-celulares da VPS também é parado durante a troca (o database.sqlite dele é substituído) e religado depois.
#>
param([Parameter(Mandatory)][string]$AdminKey, [switch]$Executar, [switch]$LevarBancosDoXeon)
. (Join-Path $PSScriptRoot 'standby-common.ps1')
$py = (Get-Command python.exe).Source
$ssh = "$env:WINDIR\System32\OpenSSH\ssh.exe"; $scp = "$env:WINDIR\System32\OpenSSH\scp.exe"
$sshO = @('-i', $AdminKey, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', "UserKnownHostsFile=$BkRoot\secrets\known_hosts")
function Vps([string]$cmd){ & $ssh @sshO $Cfg.vps_host $cmd; if($LASTEXITCODE -ne 0){ throw "VPS: '$cmd' rc=$LASTEXITCODE" } }
$countCmd = "python3 -c `"import sqlite3;c=sqlite3.connect('file:/var/www/VERITAS/backend/whaticket.sqlite?mode=ro',uri=True);print('CONNECTED=',c.execute(\\`"select count(*) from Whatsapps where status='CONNECTED'\\`").fetchone()[0])`""

if(-not (Test-Path $PromotedFlag)){ throw 'O Xeon não está promovido: nada a voltar.' }
$prom = Get-Content $PromotedFlag -Raw | ConvertFrom-Json
$since = [datetime]::Parse($prom.utc).ToLocalTime().AddMinutes(-30)   # margem: mídias desde 30 min antes da promoção
$state = (& $ssh @sshO $Cfg.vps_host "pm2 jlist | python3 -c 'import sys,json;p={x[`"name`"]:x[`"pm2_env`"][`"status`"] for x in json.load(sys.stdin)};print(p.get(`"veritas-backend`",`"absent`"))'")
SbLog "FAILBACK: promovido em $($prom.utc); backend da VPS = $state"
if($state -eq 'online'){ throw 'O veritas-backend da VPS está ONLINE: pare-o antes (pm2 stop veritas-backend veritas-sync-agent) para não haver split-brain.' }
if(-not $prom.whatsapp -and -not $LevarBancosDoXeon){
  SbLog 'promoção foi SEM WhatsApp: a VPS seguiu como primária. Volta = parar o reserva e apagar o flag (bancos da VPS mantidos).'
  if(-not $Executar){ SbLog 'simulação: nada foi alterado. Rode de novo com -Executar.'; exit 0 }
  & (Join-Path $PSScriptRoot 'standby-run.ps1') -Action stop
  Remove-Item $PromotedFlag, (Join-Path $SbState 'whatsapp-on.txt') -Force -ErrorAction SilentlyContinue
  Send-Ntfy 'VERITAS: reserva desligado' 'O Xeon deixou de ser primário (promoção era só consulta). A VPS segue normal.' 'default'
  exit 0
}
$media = Get-ChildItem "$App\backend\public" -Recurse -File | Where-Object { $_.LastWriteTime -ge $since }
SbLog ("plano: levar whaticket.sqlite, bancos do CRM e {0} mídias novas ({1:N1} MB)" -f $media.Count, (($media | Measure-Object Length -Sum).Sum / 1MB))
if(-not $Executar){ SbLog 'simulação: nada foi alterado. Rode de novo com -Executar.'; exit 0 }

$sw = [Diagnostics.Stopwatch]::StartNew()
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stg = Join-Path $SbRoot "failback\$stamp"; New-Item -ItemType Directory -Force "$stg\db" | Out-Null
& (Join-Path $PSScriptRoot 'standby-run.ps1') -Action stop
$pairs = @{ "$App\backend\whaticket.sqlite" = 'whaticket.sqlite'; "$App\Gestão de celulares\database.sqlite" = 'celulares-database.sqlite'; "$App\Gestão de celulares\sessions.sqlite" = 'celulares-sessions.sqlite' }
foreach($src in $pairs.Keys){
  & $py -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); assert d.execute('pragma quick_check').fetchone()[0]=='ok'; d.close(); s.close()" $src (Join-Path "$stg\db" $pairs[$src])
  if($LASTEXITCODE -ne 0){ throw "snapshot falhou: $src" }
}
$list = Join-Path $stg 'media.txt'
$media | ForEach-Object { $_.FullName.Substring("$App\backend\public\".Length).Replace('\','/') } | Set-Content $list -Encoding UTF8
if($media.Count){ Push-Location "$App\backend\public"; tar -czf "$stg\media-novas.tgz" -T $list; Pop-Location }
SbLog 'enviando para a VPS'
Vps "mkdir -p /root/veritas-failback/$stamp/vps-antes"
& $scp @sshO -r "$stg\db" "$($Cfg.vps_host):/root/veritas-failback/$stamp/"
if($media.Count){ & $scp @sshO "$stg\media-novas.tgz" "$($Cfg.vps_host):/root/veritas-failback/$stamp/" }
Vps $countCmd
Vps 'pm2 stop crm-celulares veritas-sync-agent'   # nada pode estar com os bancos abertos durante a troca
$C = '/var/www/VERITAS/Gestão de celulares'
Vps ("set -e; cd /root/veritas-failback/$stamp; B=/var/www/VERITAS/backend; " +
     "for f in whaticket.sqlite whaticket.sqlite-wal whaticket.sqlite-shm; do [ -f `$B/`$f ] && mv `$B/`$f vps-antes/ || true; done; " +
     "for f in database.sqlite database.sqlite-wal database.sqlite-shm sessions.sqlite sessions.sqlite-wal sessions.sqlite-shm; do [ -f `"$C/`$f`" ] && mv `"$C/`$f`" vps-antes/celulares-`$f || true; done; " +
     "install -m 600 db/whaticket.sqlite `$B/whaticket.sqlite; install -m 600 db/celulares-database.sqlite `"$C/database.sqlite`"; install -m 600 db/celulares-sessions.sqlite `"$C/sessions.sqlite`"; " +
     "[ -f media-novas.tgz ] && tar -xzf media-novas.tgz -C `$B/public || true; echo bancos-trocados")
Vps 'pm2 start crm-celulares veritas-backend veritas-sync-agent'
Start-Sleep 60
Vps $countCmd
Remove-Item $PromotedFlag, (Join-Path $SbState 'whatsapp-on.txt') -Force -ErrorAction SilentlyContinue
SbLog ("FAILBACK concluído em {0:N0}s. Bancos anteriores da VPS guardados em /root/veritas-failback/$stamp/vps-antes" -f $sw.Elapsed.TotalSeconds)
Send-Ntfy 'VERITAS: volta para a VPS concluída' 'A VPS voltou a ser o primário com os dados do período no Xeon. Se o DNS foi alterado, volte-o para a VPS.' 'default'

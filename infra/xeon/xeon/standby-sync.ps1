<#
  Mantém o VERITAS instalado e parado no Xeon (Fase 2): restaura a árvore do último backup "full"
  de forma incremental (só o que mudou) em D:\VERITAS-STANDBY\restore e reinstala dependências
  Windows quando o package-lock muda. Não sobe nada. Roda 1x por dia pela tarefa "VERITAS Standby Sync"
  e no começo da promoção.
#>
param([switch]$SkipNpm)
. (Join-Path $PSScriptRoot 'standby-common.ps1')
foreach($d in $SbRestore, $SbState, $SbLogs){ New-Item -ItemType Directory -Force $d | Out-Null }

$running = $false
try { $running = @(Get-Pm2List | Where-Object { $_.status -eq 'online' }).Count -gt 0 } catch {}
if($running){ SbLog 'reserva está rodando: sync de arquivos pulado (só roda com o reserva parado)'; exit 0 }

$sw = [Diagnostics.Stopwatch]::StartNew()
SbLog 'sync: restaurando árvore do último full (incremental)'
# node_modules ficam fora (os do Linux não servem no Windows); bancos vivos e WAL não estão no snapshot.
# (restic não aceita --include junto com --exclude: só exclusões)
$args_ = @('-r', $Repo, 'restore', 'latest', '--host', 'veritas-vps', '--tag', 'full', '--target', $SbRestore,
  '--exclude', '/var/backups', '--exclude', '/var/digisac_import', '--exclude', '/etc', '--exclude', '/var/spool',
  '--exclude', '/root', '--exclude', '/var/www/veritas-preview',
  '--exclude', 'node_modules', '--exclude', '/var/www/VERITAS/Gestão de celulares/K:*',
  '--exclude', '/var/www/VERITAS/frontend/build-antes-*',
  '--overwrite', 'if-newer')   # if-newer só compara data: if-changed relia os 19 GB (43 min)
Invoke-Restic @args_ | Select-Object -Last 3 | ForEach-Object { SbLog "  $_" }
$rc = $LASTEXITCODE
SbLog ("sync: restic rc=$rc em {0:N0}s" -f $sw.Elapsed.TotalSeconds)
if($rc -gt 1){ throw "restore rc=$rc" }   # rc=1: alguns arquivos com nome inválido no Windows (ver log)

if(-not $SkipNpm){
  $env:PUPPETEER_SKIP_DOWNLOAD = 'true'; $env:PUPPETEER_SKIP_CHROMIUM_DOWNLOAD = 'true'
  $targets = @("$App\backend", "$App\Gestão de celulares", "$App\Gestão de celulares\integracoes\veritas-agent")
  foreach($t in $targets){
    $lock = Join-Path $t 'package-lock.json'
    if(-not (Test-Path (Join-Path $t 'package.json'))){ continue }
    $hash = if(Test-Path $lock){ (Get-FileHash $lock).Hash } else { (Get-FileHash (Join-Path $t 'package.json')).Hash }
    $mark = Join-Path $t 'node_modules\.xeon-lock-hash'
    if((Test-Path $mark) -and ((Get-Content $mark -Raw).Trim() -eq $hash)){ continue }
    SbLog "npm: instalando dependências Windows em $t"
    Push-Location $t
    try {
      $cmd = if(Test-Path $lock){ 'ci' } else { 'install' }
      $ErrorActionPreference = 'Continue'
      $npmOut = @(& (Join-Path $NodeDir 'npm.cmd') $cmd --include=dev --no-audit --no-fund --loglevel=error 2>&1 | ForEach-Object { "$_" })
      $npmRc = $LASTEXITCODE
      if($npmRc -ne 0 -and $cmd -eq 'ci' -and ($npmOut -match 'EUSAGE|in sync')){
        # O package-lock da produção está fora de sincronia com o package.json (a VPS instala com "npm install").
        # Aqui é uma cópia restaurada: o lock local pode ser reescrito; o próximo sync o devolve ao da produção.
        SbLog '  npm ci recusou (lock fora de sincronia na produção): usando npm install'
        $cmd = 'install'
        $npmOut = @(& (Join-Path $NodeDir 'npm.cmd') install --include=dev --no-audit --no-fund --loglevel=error 2>&1 | ForEach-Object { "$_" })
        $npmRc = $LASTEXITCODE
      }
      $npmOut | Select-Object -Last 5 | ForEach-Object { SbLog "  $_" }
      if($npmRc -ne 0){ throw "npm $cmd falhou em $t" }
      $hash | Set-Content $mark -Encoding ASCII
    } finally { Pop-Location }
  }
  if(-not (Test-Path (Join-Path $NodeDir 'pm2.cmd'))){
    & (Join-Path $NodeDir 'npm.cmd') install -g pm2@7 --no-audit --no-fund --loglevel=error 2>&1 | Select-Object -Last 2 | ForEach-Object { SbLog "  $_" }
  }
}
(Get-Date).ToUniversalTime().ToString('o') | Set-Content (Join-Path $SbState 'last_sync.txt') -Encoding ASCII
SbLog ("sync concluído em {0:N0}s" -f $sw.Elapsed.TotalSeconds)

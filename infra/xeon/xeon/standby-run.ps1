<#
  Sobe, para ou mostra o VERITAS reserva no Xeon.
    start  : restaura os bancos do último snapshot e sobe crm-celulares, backend, frontend e sync-agent (pm2 local).
             Sem -WhatsApp, carrega a trava no-whatsapp-shim.js: nenhuma sessão de WhatsApp pode abrir.
             -WhatsApp só é aceito com o arquivo de promoção (PROMOVIDO.flag) criado pelo promote.ps1.
             -Publish publica o frontend por Cloudflare Tunnel (quick tunnel, sem conta, URL *.trycloudflare.com).
    stop   : para tudo (pm2 e túnel).
    status : estado dos processos e das portas.
#>
param(
  [Parameter(Mandatory)][ValidateSet('start','stop','status')][string]$Action,
  [switch]$WhatsApp, [switch]$Publish, [switch]$SkipDbRestore, [switch]$Detached
)
. (Join-Path $PSScriptRoot 'standby-common.ps1')
if($Action -eq 'start' -and $env:SSH_CONNECTION -and -not $Detached){
  $flags = @('-Action','start'); foreach($n in 'WhatsApp','Publish','SkipDbRestore'){ if((Get-Variable $n).Value){ $flags += "-$n" } }
  Invoke-AsTask $PSCommandPath $flags 'VERITAS Standby (execucao)'
  exit 0
}
$pm2 = Get-Pm2
$apps = 'crm-celulares,veritas-backend,veritas-frontend,veritas-sync-agent'

function Stop-Standby {
  Invoke-Pm2 delete all | Out-Null          # pm2 LOCAL do Xeon (PM2_HOME=D:\VERITAS-STANDBY\pm2), nunca o da VPS
  Invoke-Pm2 kill | Out-Null
  Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
  Remove-Item (Join-Path $SbState 'tunnel-url.txt'), (Join-Path $SbState 'whatsapp-on.txt') -ErrorAction SilentlyContinue
  SbLog 'reserva parado'
}

function Get-StandbyStatus {
  $s = [ordered]@{}
  try { foreach($p in (Get-Pm2List)){ $s[$p.name] = "$($p.status) $([int]($p.memory/1MB))MB" } } catch {}
  foreach($port in 6001, 6002, 3000){ $s["porta $port"] = [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) }
  $s['whatsapp'] = if(Test-Path (Join-Path $SbState 'whatsapp-on.txt')){ 'LIGADO' } else { 'bloqueado (shim)' }
  $tu = Join-Path $SbState 'tunnel-url.txt'; if(Test-Path $tu){ $s['url publica'] = (Get-Content $tu -Raw).Trim() }
  [pscustomobject]$s
}

switch($Action){
  'stop'   { Stop-Standby }
  'status' { Get-StandbyStatus | Format-List }
  'start'  {
    if($WhatsApp -and -not (Test-Path $PromotedFlag)){ throw 'WhatsApp só sobe via promote.ps1 (trava anti split-brain): PROMOVIDO.flag ausente' }
    if($WhatsApp){
      # Segunda trava, na hora de ligar: se a VPS responde e o backend dela está online, não liga.
      $fc = Invoke-VpsVerb 'fence-check' 25
      if($fc.ok -and $fc.out -eq 'online'){ throw 'O veritas-backend da VPS está ONLINE: WhatsApp não liga no Xeon (split-brain). Rode o promote.ps1 de novo.' }
    }
    Stop-Standby
    if(-not $SkipDbRestore){ $m = Restore-LatestDb }
    # Ambiente: o .env da VPS vale, com caminhos locais por cima (dotenv não sobrescreve variáveis já definidas).
    $env:NODE_ENV = 'production'
    $env:DB_STORAGE = "$App\backend\whaticket.sqlite"
    $env:HISTORY_RECOVERY_DIR = Join-Path $SbRoot 'recuperacao'
    if($WhatsApp){
      Remove-Item Env:\NODE_OPTIONS -ErrorAction SilentlyContinue
      'ligado ' + (Get-Date).ToString('o') | Set-Content (Join-Path $SbState 'whatsapp-on.txt')
      SbLog 'subindo COM WhatsApp (promovido)'
    } else {
      # Sem aspas e com "/": no Windows o Node trata "\" dentro de aspas do NODE_OPTIONS como escape.
      $env:NODE_OPTIONS = '--require ' + ((Join-Path $Scripts 'no-whatsapp-shim.js') -replace '\\', '/')
      Remove-Item (Join-Path $SbState 'whatsapp-on.txt') -ErrorAction SilentlyContinue
      SbLog 'subindo SEM WhatsApp (trava ativa)'
    }
    Push-Location $App
    try { Invoke-Pm2 start ecosystem.config.js --only $apps | Select-Object -Last 8 | ForEach-Object { SbLog "  $_" } } finally { Pop-Location }
    # Espera o frontend e o backend responderem.
    $ok = $false
    for($i = 0; $i -lt 90 -and -not $ok; $i++){
      Start-Sleep 2
      try { $r = Invoke-WebRequest 'http://127.0.0.1:6001/' -UseBasicParsing -TimeoutSec 5; $b = Get-NetTCPConnection -LocalPort 6002 -State Listen -ErrorAction SilentlyContinue; $ok = ($r.StatusCode -eq 200 -and $b) } catch {}
    }
    SbLog ("frontend+backend no ar: $ok")
    if($Publish){
      $tl = Join-Path $SbLogs 'cloudflared.log'; Remove-Item $tl -ErrorAction SilentlyContinue
      Start-Process (Join-Path $SbRoot 'bin\cloudflared.exe') -ArgumentList "tunnel --no-autoupdate --url http://127.0.0.1:6001 --logfile `"$tl`"" -WindowStyle Hidden
      $url = $null
      for($i = 0; $i -lt 45 -and -not $url; $i++){ Start-Sleep 2; $url = (Select-String -Path $tl -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1).Matches.Value }
      if($url){ $url | Set-Content (Join-Path $SbState 'tunnel-url.txt'); SbLog "publicado em $url" } else { SbLog 'túnel não informou URL (ver cloudflared.log)' }
    }
    Get-StandbyStatus | Format-List | Out-String | ForEach-Object { SbLog $_.Trim() }
    if(-not $ok){ exit 1 }
  }
}

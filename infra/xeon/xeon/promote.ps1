<#
  PROMOÇÃO: o Xeon assume o VERITAS (um comando). Rodar no Xeon, de preferência pelo atalho/tarefa
  "VERITAS Promover" ou numa sessão RDP (processos iniciados por SSH morrem quando a sessão fecha;
  o script se reinicia sozinho como tarefa agendada se perceber que está numa sessão SSH).

    powershell -File E:\VERITAS-BACKUP\scripts\promote.ps1                       # sem WhatsApp (só leitura/atendimento web)
    powershell -File E:\VERITAS-BACKUP\scripts\promote.ps1 -ComWhatsApp          # com WhatsApp, se a trava liberar
    powershell -File E:\VERITAS-BACKUP\scripts\promote.ps1 -ComWhatsApp -VpsDesligadaNoPainel
                                                                                  # VPS inacessível E desligada no painel da Hostinger

  Trava anti split-brain (a mesma sessão do WhatsApp nunca roda nos dois lados):
    * VPS responde por SSH: o script PARA o veritas-backend e o veritas-sync-agent da VPS (fence), confirma
      que pararam, faz um último backup dos bancos (RPO zero) e só então sobe o WhatsApp no Xeon.
    * VPS não responde: só sobe o WhatsApp com -VpsDesligadaNoPainel, isto é, o dono desligou a VPS no
      painel da Hostinger (é a única prova de que ela não volta sozinha com as sessões). Sem isso, sobe sem WhatsApp.
    * VPS saudável (site 200 e backend online): aborta, a menos que -Forcar.
  Depois de promovido, o monitor do Xeon aplica o fence de novo se a VPS voltar sozinha.
#>
param([switch]$ComWhatsApp, [switch]$VpsDesligadaNoPainel, [switch]$Forcar, [switch]$SemPublicar, [switch]$Rapido, [switch]$SyncCompleto, [switch]$ComMidias, [switch]$Detached)
. (Join-Path $PSScriptRoot 'standby-common.ps1')

if($env:SSH_CONNECTION -and -not $Detached){
  # Reexecuta como tarefa agendada para os processos sobreviverem ao fim da sessão SSH.
  $flags = @(); foreach($n in 'ComWhatsApp','VpsDesligadaNoPainel','Forcar','SemPublicar','Rapido','SyncCompleto','ComMidias'){ if((Get-Variable $n).Value){ $flags += "-$n" } }
  Invoke-AsTask $PSCommandPath $flags 'VERITAS Promover (execucao)'
  exit 0
}

$sw = [Diagnostics.Stopwatch]::StartNew()
SbLog "=== PROMOÇÃO solicitada (ComWhatsApp=$ComWhatsApp VpsDesligadaNoPainel=$VpsDesligadaNoPainel Forcar=$Forcar)"
if(Test-Path $PromotedFlag){ SbLog 'já promovido (PROMOVIDO.flag existe). Para reiniciar: standby-run.ps1 -Action stop e apague o flag.'; exit 1 }

# 1) Diagnóstico da VPS (3 rodadas em ~2 min, ou 1 com -Rapido)
$rounds = if($Rapido){ 1 } else { 3 }
$obs = @()
for($i = 1; $i -le $rounds; $i++){
  $t = Test-Vps; $obs += $t
  SbLog "VPS rodada ${i}: https=$($t.https) tcp22=$($t.tcp22) ssh=$($t.ssh) backend=$($t.backend) internet_xeon=$($t.internet)"
  if($i -lt $rounds){ Start-Sleep 50 }
}
if(-not ($obs | Where-Object internet)){ SbLog 'ABORTADO: o Xeon está sem internet.'; exit 2 }
$last = $obs[-1]
$healthy = ($last.https -eq 200 -and $last.backend -eq 'online')
if($healthy -and -not $Forcar){ SbLog 'ABORTADO: a VPS está saudável (site 200 e backend online). Use -Forcar se tiver certeza.'; exit 3 }

# 2) Trava anti split-brain
$wa = $false
if($ComWhatsApp){
  if($obs | Where-Object ssh){
    SbLog 'VPS responde por SSH: aplicando fence (parar backend e sync-agent da VPS)'
    $f = Invoke-VpsVerb 'fence CONFIRMO-PARAR-VPS' 90
    $chk = Invoke-VpsVerb 'fence-check' 30
    SbLog "fence rc=$($f.rc) backend VPS agora=$($chk.out)"
    if($chk.ok -and $chk.out -ne 'online'){
      SbLog 'último backup dos bancos antes de assumir (RPO zero)'
      # O backup precisa ser DEPOIS do fence. Se a tarefa agendada estiver rodando (mutex), espera e tenta de novo.
      $fenceUtc = (Get-Date).ToUniversalTime().AddSeconds(-5)
      $okSnap = $false
      for($k = 1; $k -le 8 -and -not $okSnap; $k++){
        & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $BkRoot 'scripts\veritas-backup.ps1') -Mode db | ForEach-Object { SbLog "  $_" }
        $snapUtc = Get-LatestDbSnapUtc
        $okSnap = ($snapUtc -and $snapUtc -gt $fenceUtc)
        if(-not $okSnap){ SbLog "  snapshot pós-fence ainda não existe (último: $snapUtc); nova tentativa em 20 s"; Start-Sleep 20 }
      }
      if($okSnap){ $wa = $true; SbLog "snapshot pós-fence ok ($snapUtc UTC)" }
      else { SbLog 'SEM snapshot pós-fence: subindo SEM WhatsApp (os bancos do Xeon estariam atrás da VPS)' }
    } else { SbLog 'fence NÃO confirmado: subindo SEM WhatsApp' }
  } elseif($VpsDesligadaNoPainel){
    SbLog 'VPS inacessível e dono confirmou que ela está DESLIGADA no painel: WhatsApp liberado'
    $wa = $true
  } else {
    SbLog 'VPS inacessível, mas sem prova de que está desligada (-VpsDesligadaNoPainel): subindo SEM WhatsApp'
  }
}

# 3) Arquivos. O sync completo leva ~22 min (o restic percorre 180 mil arquivos). Só é feito se o código da
#    produção mudou desde o último sync (git HEAD diferente), se o último sync tem mais de 26 h ou com -SyncCompleto.
#    Senão sobe já com a árvore do sync diário e completa as mídias novas depois de no ar.
$prodHead = Get-ProdGitHead; $treeHead = Get-TreeGitHead
$syncFile = Join-Path $SbState 'last_sync.txt'
$syncAge = if(Test-Path $syncFile){ ((Get-Date).ToUniversalTime() - [datetime]::Parse((Get-Content $syncFile -Raw).Trim()).ToUniversalTime()).TotalHours } else { 1e9 }
$full = $SyncCompleto -or $syncAge -gt 26 -or -not $prodHead -or $prodHead -ne $treeHead
SbLog ("arquivos: git produção={0} reserva={1} último sync há {2:N1} h -> {3}" -f "$prodHead".Substring(0, [Math]::Min(8, "$prodHead".Length)), "$treeHead".Substring(0, [Math]::Min(8, "$treeHead".Length)), $syncAge, $(if($full){ 'sync completo' } else { 'rápido (mídias depois)' }))
if($full){ & (Join-Path $PSScriptRoot 'standby-sync.ps1') }
[ordered]@{ utc = (Get-Date).ToUniversalTime().ToString('o'); whatsapp = $wa; vps = $last } | ConvertTo-Json -Depth 4 | Set-Content $PromotedFlag -Encoding UTF8

# 4) Sobe e publica
$runArgs = @{ Action = 'start' }
if($wa){ $runArgs.WhatsApp = $true }
if(-not $SemPublicar){ $runArgs.Publish = $true }
& (Join-Path $PSScriptRoot 'standby-run.ps1') @runArgs
# Mídias novas: a varredura leva ~20 min e disputa disco/RAM com o reserva. No Xeon de 4 GB isso ajudou a travar
# o backend no teste de 14/12; só com -ComMidias (ou rode Restore-Media depois, com o sistema estável).
if(-not $full -and $ComMidias){ Restore-Media } elseif(-not $full){ SbLog 'mídias novas (até 4 h) NÃO restauradas: use -ComMidias ou Restore-Media depois' }
$url = if(Test-Path (Join-Path $SbState 'tunnel-url.txt')){ (Get-Content (Join-Path $SbState 'tunnel-url.txt') -Raw).Trim() } else { '(sem túnel)' }
SbLog ("=== PROMOVIDO em {0:N0}s. WhatsApp={1}. Acesso: {2}" -f $sw.Elapsed.TotalSeconds, $wa, $url)
SbLog 'DNS: veritas.realess.com.br está na Joinvix (ns1/ns2.joinvix.com.br). Ver README infra/xeon, seção DNS.'
Send-Ntfy 'VERITAS: Xeon PROMOVIDO' "O Xeon assumiu o VERITAS. WhatsApp=$wa. Acesso: $url"

<#
  Monitor do Xeon (tarefa "VERITAS Monitor", a cada 2 min). Semiautomático: detecta, avisa e deixa o
  comando de promoção pronto; NÃO promove sozinho (motivo no README: do escritório não dá para distinguir
  "VPS caiu" de "caminho até a VPS caiu", e uma promoção errada com WhatsApp derruba as sessões).
  Também:
    * se o Xeon estiver PROMOVIDO e a VPS voltar com o backend online, aplica o fence na hora (anti split-brain);
    * gera o painel E:\VERITAS-BACKUP\painel.html (VPS, backups, teste de restauração, reserva).
#>
. (Join-Path $PSScriptRoot 'standby-common.ps1')
$ms = Join-Path $SbState 'monitor.json'
$prev = if(Test-Path $ms){ Get-Content $ms -Raw | ConvertFrom-Json } else { [pscustomobject]@{ fails = 0; alerted = $false; last_alert_utc = $null } }
$t = Test-Vps
$bad = -not ($t.https -eq 200 -and $t.backend -eq 'online')
if(-not $t.internet){ $bad = $false }                    # sem internet no Xeon não é falha da VPS
$fails = if($bad){ [int]$prev.fails + 1 } else { 0 }
$alerted = [bool]$prev.alerted; $lastAlert = $prev.last_alert_utc; $vpsBackNoted = $false
$outage = $prev.outage_start_utc
if($bad -and -not $outage){ $outage = (Get-Date).ToUniversalTime().ToString('o') }

if(Test-Path $PromotedFlag){
  # Só faz o fence se o WhatsApp estiver LIGADO no Xeon. Promovido sem WhatsApp (só consulta), a VPS é a
  # única dona das sessões: pará-la ao voltar derrubaria o atendimento sem necessidade.
  $waXeon = Test-Path (Join-Path $SbState 'whatsapp-on.txt')
  if($t.ssh -and $t.backend -eq 'online' -and -not $waXeon){
    if(-not $prev.vps_back_noted){ Send-Ntfy 'VERITAS: VPS voltou' 'A VPS voltou com o backend ligado. O Xeon está promovido SEM WhatsApp, então nada foi parado. Faça a volta (failback) quando quiser.' 'default' }
    $vpsBackNoted = $true
  } elseif($t.ssh -and $t.backend -eq 'online'){
    $f = Invoke-VpsVerb 'fence CONFIRMO-PARAR-VPS' 90
    SbLog "MONITOR: VPS voltou com backend online enquanto o Xeon é primário: fence rc=$($f.rc)"
    Send-Ntfy 'VERITAS: VPS voltou' 'A VPS voltou sozinha com o backend ligado enquanto o Xeon é o primário. O backend da VPS foi parado (anti split-brain). Faça a volta pelo roteiro failback quando quiser.'
  }
} elseif($fails -ge 3){
  $since = if($lastAlert){ ((Get-Date).ToUniversalTime() - [datetime]::Parse($lastAlert).ToUniversalTime()).TotalMinutes } else { 1e9 }
  if(-not $alerted -or $since -ge 30){
    $cmd = 'powershell -File E:\VERITAS-BACKUP\scripts\promote.ps1 -ComWhatsApp'
    Send-Ntfy 'VERITAS: VPS FORA' ("VPS fora há ~{0} min (https={1}, ssh={2}, backend={3}). Para o Xeon assumir: {4}  (se a VPS estiver inacessível, desligue-a no painel da Hostinger e acrescente -VpsDesligadaNoPainel)" -f ($fails * 2), $t.https, $t.ssh, $t.backend, $cmd) 'urgent'
    $alerted = $true; $lastAlert = (Get-Date).ToUniversalTime().ToString('o')
  }
} elseif(-not $bad -and $alerted){
  # Vai pelo 1722 (a VPS voltou); a fila do que saiu só pelo ntfy segue junto como resumo.
  $ini = if($outage){ [datetime]::Parse($outage).ToLocalTime() } else { $null }
  $txt = if($ini){ "A VPS ficou com problema de {0:dd/MM HH:mm} a {1:HH:mm} (~{2:N0} min) e voltou a responder normalmente. Nenhuma promoção feita." -f $ini, (Get-Date), ((Get-Date) - $ini).TotalMinutes } else { 'A VPS voltou a responder normalmente. Nenhuma promoção feita.' }
  Send-Ntfy 'VERITAS: VPS normalizada' $txt 'default'
  $alerted = $false
}
if(-not $bad){ $outage = $null }
[pscustomobject]@{ fails = $fails; alerted = $alerted; last_alert_utc = $lastAlert; vps_back_noted = [bool]$vpsBackNoted; outage_start_utc = $outage; last = $t } | ConvertTo-Json -Depth 4 | Set-Content $ms -Encoding UTF8

# ---- painel ----
function Age($p){ if(Test-Path $p){ $d = [datetime]::Parse((Get-Content $p -Raw).Trim()); '{0:N0} min' -f ((Get-Date).ToUniversalTime() - $d.ToUniversalTime()).TotalMinutes } else { 'nunca' } }
$bk = Join-Path $BkRoot 'state'
$rt = if(Test-Path "$bk\restore-test-last.json"){ Get-Content "$bk\restore-test-last.json" -Raw | ConvertFrom-Json } else { $null }
$rows = [ordered]@{
  'VPS: site (HTTP)' = $t.https; 'VPS: SSH' = $t.ssh; 'VPS: backend' = $t.backend; 'Falhas seguidas' = $fails
  'Xeon promovido?' = (Test-Path $PromotedFlag)
  'Último backup dos bancos' = (Age "$bk\last_db.txt"); 'Último backup completo' = (Age "$bk\last_full.txt")
  'Última verificação (check)' = (Age "$bk\last_maintenance.txt"); 'Último teste de restauração' = (Age "$bk\last_restore_test.txt")
  'Teste: mensagens/tickets' = $(if($rt){ "$($rt.restored.Messages) / $($rt.restored.Tickets) (ok=$($rt.ok))" } else { '-' })
  'Reserva: último sync' = (Age "$SbState\last_sync.txt")
  'Disco E: livre' = ('{0:N0} GB' -f ((Get-PSDrive E).Free / 1GB)); 'RAM livre' = ('{0:N0} MB' -f ((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1KB))
}
$tr = ($rows.GetEnumerator() | ForEach-Object { "<tr><td>$($_.Key)</td><td>$([Net.WebUtility]::HtmlEncode([string]$_.Value))</td></tr>" }) -join "`n"
$color = if($bad){ '#b91c1c' } else { '#15803d' }
@"
<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>VERITAS · backup e reserva</title>
<style>body{font:15px system-ui;margin:2rem;color:#1f2937}h1{font-size:1.2rem}td{padding:.35rem .8rem;border-bottom:1px solid #e5e7eb}.s{color:$color;font-weight:600}</style></head>
<body><h1>VERITAS · backup e reserva no Xeon</h1><p class="s">$(if($bad){'VPS com problema'}else{'VPS ok'}) · atualizado $(Get-Date -Format 'dd/MM/yyyy HH:mm')</p><table>$tr</table></body></html>
"@ | Set-Content (Join-Path $BkRoot 'painel.html') -Encoding UTF8

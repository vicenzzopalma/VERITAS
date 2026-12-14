# Canal de alerta do backup e da reserva do VERITAS no Xeon. Dot-source: . .\alert-common.ps1
#
# Caminho principal: WhatsApp do 1722 (Evolution "disparo-9627", que roda NA VPS) para o 2539 do dono.
#   O Xeon chama o forced command da chave do backup com o verbo "alerta" e manda severidade, título e texto
#   pelo stdin; na VPS o script repassa para /usr/local/sbin/veritas-alerta (destino fixo, dedup, teto de envio).
#   A chave da Evolution nunca passa pelo Xeon.
# Reserva: ntfy (push). Usado quando o caminho da VPS falha, o que inclui "VPS fora": o 1722 está na VPS.
#   O que não saiu pelo WhatsApp fica na fila (alert-pending-wa.txt) e vai em resumo no próximo envio
#   que der certo, por exemplo o aviso de que a VPS voltou.
$AlRoot  = 'E:\VERITAS-BACKUP'
$AlState = Join-Path $AlRoot 'state'
$AlCfg   = Get-Content (Join-Path $AlRoot 'secrets\config.json') -Raw | ConvertFrom-Json

function Send-ViaVps([string]$sev, [string]$title, [string]$text){
  $in = Join-Path $AlState ("alerta-{0}.txt" -f [guid]::NewGuid().ToString('N'))
  $o  = "$in.out"
  try {
    # 1a linha severidade, 2a título, resto o texto. Sem segredo.
    [IO.File]::WriteAllText($in, "$sev`n$title`n$text`n", (New-Object Text.UTF8Encoding($false)))
    $a = "-i `"$AlRoot\secrets\vps_backup_ed25519`" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes " +
         "-o UserKnownHostsFile=`"$AlRoot\secrets\known_hosts`" -o ConnectTimeout=10 $($AlCfg.vps_host) alerta"
    $p = Start-Process "$env:WINDIR\System32\OpenSSH\ssh.exe" -ArgumentList $a -WindowStyle Hidden -PassThru `
         -RedirectStandardInput $in -RedirectStandardOutput $o -RedirectStandardError "$o.err"
    $null = $p.Handle
    if(-not $p.WaitForExit(45000)){ Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; return 124 }
    return $p.ExitCode
  } finally { Remove-Item $in, $o, "$o.err" -ErrorAction SilentlyContinue }
}

function Send-Ntfy-Raw([string]$title, [string]$text, [string]$prio){
  if(-not $AlCfg.ntfy_url){ return $false }
  try { Invoke-RestMethod -Method Post -Uri $AlCfg.ntfy_url -Body ([Text.Encoding]::UTF8.GetBytes($text)) -Headers @{ Title = $title; Priority = $prio } -TimeoutSec 20 | Out-Null; $true } catch { $false }
}

function Send-VeritasAlert([string]$title, [string]$text, [ValidateSet('info','aviso','critico','teste')][string]$sev = 'aviso'){
  # Devolve o canal usado: 'whatsapp', 'ntfy' ou 'nenhum'. Grava sempre no ALERTAS.log.
  $pend = Join-Path $AlState 'alert-pending-wa.txt'
  $body = $text
  if(Test-Path $pend){
    $q = @(Get-Content $pend -Encoding UTF8)
    if($q.Count){ $body = $text + "`n`nEnquanto o WhatsApp estava indisponível, saíram só pelo ntfy:`n" + (($q | Select-Object -Last 15) -join "`n") }
  }
  $rc = Send-ViaVps $sev $title $body
  $canal = 'nenhum'
  # Saídas do enviador da VPS: 0 enviado, 2 duplicado na janela, 3 retido no teto (vai no resumo dele).
  # 75 = enviador ausente; 5 = falha no WhatsApp; 255/124 = VPS inacessível.
  if($rc -in 0, 2, 3){
    $canal = 'whatsapp'; Remove-Item $pend -ErrorAction SilentlyContinue
  } else {
    $prio = if($sev -eq 'critico'){ 'urgent' } elseif($sev -eq 'aviso'){ 'high' } else { 'default' }
    if(Send-Ntfy-Raw $title $text $prio){ $canal = 'ntfy' }
    Add-Content $pend ("{0:dd/MM HH:mm} {1}: {2}" -f (Get-Date), $title, ($text -replace '\s+', ' ')) -Encoding UTF8
  }
  Add-Content (Join-Path $AlRoot 'logs\ALERTAS.log') ("{0:o} [{1}|{2}|vps_rc={3}] {4}: {5}" -f (Get-Date), $sev, $canal, $rc, $title, ($text -replace '\s+', ' ')) -Encoding UTF8
  $canal
}

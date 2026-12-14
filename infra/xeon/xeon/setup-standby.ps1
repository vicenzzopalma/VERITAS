<#
  Registra as tarefas da Fase 2 e das melhorias (idempotente). Rodar no Xeon como o usuário do serviço.
    VERITAS Monitor                 a cada 2 min   monitor.ps1 (VPS, painel, fence se a VPS voltar com o Xeon promovido)
    VERITAS Standby Sync            a cada 4 h a partir de 06:30   standby-sync.ps1 (reserva instalado e atualizado, parado)
    VERITAS Teste de Restauracao    domingo 05:30  veritas-restore-test.ps1
    VERITAS Promover                sob demanda    promote.ps1 -ComWhatsApp (um clique, com a trava anti split-brain)
  Também cria o canal de alerta (tópico ntfy aleatório) se ainda não houver.
#>
$ErrorActionPreference = 'Stop'
$Root = 'E:\VERITAS-BACKUP'; $S = "$Root\scripts"
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$pri = New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Highest
function Act($file, $extra = ''){ New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$S\$file`" $extra" }
$base = @{ Principal = $pri; Force = $true }

$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
Register-ScheduledTask -TaskName 'VERITAS Monitor' -Action (Act 'monitor.ps1') -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 2)) -Settings $set @base | Out-Null

$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 4) -StartWhenAvailable
# A cada 4 h (06:30, 10:30, ... 02:30): reserva com o código de no máximo ~4 h, o que deixa a promoção no caminho
# rápido depois de deploys. 02:30 termina antes da manutenção do repositório (03:00).
$syncTrig = New-ScheduledTaskTrigger -Once -At '06:30' -RepetitionInterval (New-TimeSpan -Hours 4) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName 'VERITAS Standby Sync' -Action (Act 'standby-sync.ps1') -Trigger $syncTrig -Settings $set @base | Out-Null

$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable
Register-ScheduledTask -TaskName 'VERITAS Teste de Restauracao' -Action (Act 'veritas-restore-test.ps1') -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '05:30') -Settings $set @base | Out-Null

$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName 'VERITAS Promover' -Action (Act 'promote.ps1' '-ComWhatsApp -Detached') -Settings $set @base | Out-Null

$cfgPath = "$Root\secrets\config.json"
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
if(-not $cfg.ntfy_url){
  $b = New-Object byte[] 12; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $cfg.ntfy_url = 'https://ntfy.sh/veritas-xeon-' + (($b | ForEach-Object { $_.ToString('x2') }) -join '')
  $cfg | ConvertTo-Json | Set-Content $cfgPath -Encoding UTF8
  Write-Output "canal de alerta criado (tópico ntfy em $cfgPath)"
}
Get-ScheduledTask 'VERITAS*' | Select-Object TaskName, State | Format-Table -AutoSize

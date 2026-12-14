<#
  Prepara o Xeon para o backup do VERITAS (idempotente). Rodar como o usuário do serviço
  ("servidor dev"), com privilégio de administrador, a partir de infra\xeon\xeon\.
    - pastas em E:\VERITAS-BACKUP com ACL só para o usuário do serviço (+ SYSTEM);
    - senha do repositório restic aleatória (gerada uma vez, nunca impressa);
    - chave SSH dedicada para a VPS (a pública vai para authorized_keys da VPS com forced command);
    - repositório restic em E:\VERITAS-BACKUP\repo;
    - tarefa agendada "VERITAS Backup" a cada 15 min (S4U: roda sem sessão aberta e sem senha gravada).
#>
param(
  [string]$VpsHost = 'root@187.77.243.224',
  [string]$VpsHostKeyFile  # known_hosts com a chave da VPS já conferida
)
$ErrorActionPreference = 'Stop'
$Root = 'E:\VERITAS-BACKUP'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
foreach($d in 'bin','repo','secrets','logs','scripts','state','cache','restore-test'){ New-Item -ItemType Directory -Force (Join-Path $Root $d) | Out-Null }

# ACL: herança cortada; só o usuário do serviço e SYSTEM.
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $Root /inheritance:r /grant:r "${me}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" /C /Q | Out-Null
icacls "$Root\*" /reset /T /C /Q | Out-Null   # filhos herdam só da raiz
icacls $Root /setowner $me /T /C /Q | Out-Null

$Sec = Join-Path $Root 'secrets'
$pass = Join-Path $Sec 'restic.pass'
if(-not (Test-Path $pass)){
  $b = New-Object byte[] 36; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  [Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_') | Set-Content $pass -NoNewline -Encoding ASCII
  Write-Output 'senha do repositório gerada (guarde uma cópia no cofre de senhas do dono)'
}
$key = Join-Path $Sec 'vps_backup_ed25519'
if(-not (Test-Path $key)){ ssh-keygen -q -t ed25519 -N '""' -C 'veritas-xeon-backup' -f $key | Out-Null }
if($VpsHostKeyFile){ Copy-Item $VpsHostKeyFile (Join-Path $Sec 'known_hosts') -Force }

$cfgPath = Join-Path $Sec 'config.json'
if(-not (Test-Path $cfgPath)){
  [ordered]@{ vps_host = $VpsHost; ntfy_url = ''; max_db_age_min = 45; max_full_age_min = 180 } | ConvertTo-Json | Set-Content $cfgPath -Encoding UTF8
}

Copy-Item (Join-Path $Here '*.ps1') (Join-Path $Root 'scripts') -Force
Copy-Item (Join-Path $Here '*.py') (Join-Path $Root 'scripts') -Force -ErrorAction SilentlyContinue

$env:RESTIC_PASSWORD_FILE = $pass
if(-not (Test-Path (Join-Path $Root 'repo\config'))){ & (Join-Path $Root 'bin\restic.exe') -r (Join-Path $Root 'repo') init | Out-Null; Write-Output 'repositório restic criado' }

# Tarefa agendada a cada 15 min, S4U, sem sobreposição.
$act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$Root\scripts\veritas-backup.ps1`""
$trg = New-ScheduledTaskTrigger -Once -At ((Get-Date).Date.AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Minutes 15)
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$pri = New-ScheduledTaskPrincipal -UserId $me -LogonType S4U -RunLevel Highest
Register-ScheduledTask -TaskName 'VERITAS Backup' -Action $act -Trigger $trg -Settings $set -Principal $pri -Force | Out-Null
Write-Output 'tarefa "VERITAS Backup" registrada (15 min)'
Write-Output ("chave pública para a VPS: " + (Get-Content "$key.pub"))

# O repositório só tem blocos criptografados: o antivírus não ganha nada escaneando e consome RAM/CPU do Xeon.
try { Add-MpPreference -ExclusionPath (Join-Path $Root 'repo'), (Join-Path $Root 'cache'); Write-Output 'Defender: exclusão do repo/cache aplicada' } catch { Write-Output "Defender: não foi possível excluir o repo ($($_.Exception.Message))" }

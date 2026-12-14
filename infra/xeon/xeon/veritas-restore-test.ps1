<#
  Teste de restauração do backup do VERITAS (manual ou semanal pela tarefa "VERITAS Teste de Restauracao").
  Restaura o último snapshot dos bancos em E:\VERITAS-BACKUP\restore-test\<data>, confere integridade,
  hash e contagens contra o manifesto e compara com a produção agora (só leitura, via verbo "counts").
#>
param([string]$Tag = 'db', [switch]$Keep)
$ErrorActionPreference = 'Stop'
$Root = 'E:\VERITAS-BACKUP'
$env:RESTIC_PASSWORD_FILE = "$Root\secrets\restic.pass"
$env:RESTIC_CACHE_DIR = "$Root\cache"
$Cfg = Get-Content "$Root\secrets\config.json" -Raw | ConvertFrom-Json
$py = (Get-Command python.exe).Source
$dst = Join-Path "$Root\restore-test" ("{0:yyyyMMdd-HHmmss}" -f (Get-Date))
$log = Join-Path "$Root\logs" 'restore-test.log'
function Log($m){ $l = "{0:yyyy-MM-ddTHH:mm:ss} {1}" -f (Get-Date), $m; Add-Content $log $l -Encoding UTF8; [Console]::Out.WriteLine($l) }

$sw = [Diagnostics.Stopwatch]::StartNew()
Log "restaurando latest (tag $Tag) em $dst"
& { $ErrorActionPreference = 'Continue'; & "$Root\bin\restic.exe" -r "$Root\repo" restore latest --host veritas-vps --tag $Tag --target $dst --include /var/backups/veritas-snap 2>&1 | ForEach-Object { "$_" } } | Select-Object -Last 2 | ForEach-Object { Log "  $_" }
if($LASTEXITCODE -ne 0){ throw "restic restore rc=$LASTEXITCODE" }
$restoreSec = [int]$sw.Elapsed.TotalSeconds

$liveFile = Join-Path $dst 'live_counts.json'
cmd /c "ssh -i `"$Root\secrets\vps_backup_ed25519`" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=`"$Root\secrets\known_hosts`" -o ConnectTimeout=20 $($Cfg.vps_host) counts < NUL > `"$liveFile`" 2>NUL"

$out = & $py "$Root\scripts\restore_check.py" (Join-Path $dst 'var\backups\veritas-snap') $liveFile
$rc = $LASTEXITCODE
$out | ForEach-Object { Log "  $_" }
$res = ($out -join "`n") | ConvertFrom-Json
$res | Add-Member restore_seconds $restoreSec
$res | Add-Member total_seconds ([int]$sw.Elapsed.TotalSeconds)
$res | ConvertTo-Json -Depth 5 | Set-Content "$Root\state\restore-test-last.json" -Encoding UTF8
if($rc -eq 0){
  (Get-Date).ToUniversalTime().ToString('o') | Set-Content "$Root\state\last_restore_test.txt" -Encoding ASCII
  Log "TESTE OK em $($res.total_seconds)s"
} else {
  Log 'TESTE FALHOU'
  if($Cfg.ntfy_url){ try { Invoke-RestMethod -Method Post -Uri $Cfg.ntfy_url -Body ([Text.Encoding]::UTF8.GetBytes('Teste de restauração do backup do VERITAS falhou. Ver logs no Xeon.')) -Headers @{Title='VERITAS backup: restauração';Priority='high'} | Out-Null } catch {} }
}
if(-not $Keep){ Remove-Item $dst -Recurse -Force }
exit $rc

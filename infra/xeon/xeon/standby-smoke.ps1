<#
  Teste de fumaça do VERITAS reserva no Xeon (Fase 2). Rodar com o reserva NO AR (standby-run.ps1 -Action start).
    1. cria um usuário temporário SÓ na cópia restaurada do banco (D:\VERITAS-STANDBY\...\whaticket.sqlite),
       com senha aleatória gerada aqui (nunca gravada nem impressa);
    2. faz login pela API do backend reserva (127.0.0.1:6002/auth/login);
    3. lista tickets e lê as mensagens do ticket mais recente;
    4. confere o frontend (127.0.0.1:6001) e a trava sem WhatsApp (nenhuma conexão CONNECTED aberta aqui);
    5. apaga o usuário temporário (a cópia também é sobrescrita no próximo start).
  Nunca roda contra a VPS.
  -EnviarTicket N -Texto "..." : com o Xeon PROMOVIDO e WhatsApp ligado, envia uma mensagem de teste pelo ticket N
  (usar só um ticket do próprio dono; nunca de cliente).
#>
param([int]$EnviarTicket = 0, [string]$Texto = '')
. (Join-Path $PSScriptRoot 'standby-common.ps1')
$db = "$App\backend\whaticket.sqlite"
$py = (Get-Command python.exe).Source
$email = 'standby-teste@xeon.local'
$pw = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
$res = [ordered]@{ utc = (Get-Date).ToUniversalTime().ToString('o') }
$sw = [Diagnostics.Stopwatch]::StartNew()
try {
  # hash bcrypt com o bcryptjs do próprio backend; a senha vai pelo ambiente, não pela linha de comando
  $env:SMOKE_PW = $pw
  Push-Location "$App\backend"
  try { $hash = (& (Join-Path $NodeDir 'node.exe') -e "process.stdout.write(require('bcryptjs').hashSync(process.env.SMOKE_PW, 10))").Trim() } finally { Pop-Location }
  Remove-Item Env:\SMOKE_PW
  if($hash -notmatch '^\$2'){ throw 'bcrypt indisponível no backend reserva' }
  $env:SMOKE_HASH = $hash
  # código Python em arquivo: o PowerShell 5.1 tira as aspas internas de argumentos de programas nativos
  $pyf = Join-Path $SbState 'smoke-user.py'
  Set-Content $pyf -Encoding UTF8 -Value @'
import os, sqlite3, sys
c = sqlite3.connect(sys.argv[1], timeout=30)
c.execute("delete from Users where email=?", (sys.argv[2],))
if sys.argv[3] == 'del':
    c.commit(); sys.exit(0)
cols = {r[1] for r in c.execute("pragma table_info(Users)")}
row = {'name': 'Teste reserva Xeon', 'email': sys.argv[2], 'passwordHash': os.environ['SMOKE_HASH'], 'profile': 'admin',
       'tokenVersion': 0, 'status': 'active', 'canAccessConnections': 0, 'connectionSectors': '[]'}
row = {k: v for k, v in row.items() if k in cols}
c.execute("insert into Users(%s,createdAt,updatedAt) values(%s,datetime('now'),datetime('now'))" % (','.join(row), ','.join('?' * len(row))), tuple(row.values()))
c.commit()
'@
  & $py $pyf $db $email 'add'
  Remove-Item Env:\SMOKE_HASH
  if($LASTEXITCODE -ne 0){ throw 'falha ao criar usuário temporário' }

  $body = @{ email = $email; password = $pw } | ConvertTo-Json
  $login = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:6002/auth/login' -ContentType 'application/json' -Body $body -TimeoutSec 30
  $res.login = [bool]$login.token
  $h = @{ Authorization = "Bearer $($login.token)" }
  $tk = Invoke-RestMethod -Uri 'http://127.0.0.1:6002/tickets?showAll=true&pageNumber=1' -Headers $h -TimeoutSec 60
  $res.tickets_count = $tk.count
  $res.tickets_page = @($tk.tickets).Count
  $first = @($tk.tickets)[0]
  if($first){
    $ms = Invoke-RestMethod -Uri "http://127.0.0.1:6002/messages/$($first.id)?pageNumber=1" -Headers $h -TimeoutSec 60
    $res.messages_read = @($ms.messages).Count
  }
  if($EnviarTicket -gt 0){
    if(-not (Test-Path (Join-Path $SbState 'whatsapp-on.txt'))){ throw 'envio de teste só com o WhatsApp ligado (promovido)' }
    $sb = @{ body = $Texto; fromMe = $true; read = 1 } | ConvertTo-Json
    $null = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:6002/messages/$EnviarTicket" -Headers $h -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($sb)) -TimeoutSec 60
    $res.enviado_ticket = $EnviarTicket
  }
  $res.frontend = (Invoke-WebRequest 'http://127.0.0.1:6001/' -UseBasicParsing -TimeoutSec 15).StatusCode
  $res.whatsapp_lock = -not (Test-Path (Join-Path $SbState 'whatsapp-on.txt'))
  $res.ok = ($res.login -and $res.tickets_page -gt 0 -and $res.frontend -eq 200 -and ($res.whatsapp_lock -or (Test-Path $PromotedFlag)))
} catch {
  $res.ok = $false; $res.error = $_.Exception.Message
} finally {
  if(Test-Path $pyf){ & $py $pyf $db $email 'del'; Remove-Item $pyf -ErrorAction SilentlyContinue }
  $pw = $null
}
$res.seconds = [int]$sw.Elapsed.TotalSeconds
$res | ConvertTo-Json | Set-Content (Join-Path $SbState 'smoke-last.json') -Encoding UTF8
SbLog ("smoke: " + ($res | ConvertTo-Json -Compress))
if(-not $res.ok){ exit 1 }

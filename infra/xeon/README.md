# VERITAS · backup e reserva no Xeon do escritório

O Xeon do escritório (`VICENZZO_SERVER`, Windows 10, 4 GB) cumpre dois papéis:

1. **Backup completo e versionado** do VERITAS. O Xeon puxa os dados da VPS e guarda tudo no disco `E:`.
2. **Segunda opção (reserva).** O VERITAS fica instalado e parado no `D:`. Um comando o promove a primário se a VPS cair.

Nenhuma porta foi aberta na VPS e nenhum processo de produção foi reiniciado para montar isto.

## Arquitetura

```
 Xeon (escritório, atrás de NAT)                                  VPS 187.77.243.224
 ┌──────────────────────────────────────────┐   SSH (saída)   ┌────────────────────────────────┐
 │ tarefa "VERITAS Backup" (15 min)         │ ──────────────▶ │ forced command                  │
 │  rest-server 127.0.0.1:8765 --append-only│ ◀── túnel -R ── │ /opt/veritas-backup/...remote.sh│
 │  E:\VERITAS-BACKUP\repo (restic, cifrado)│   127.0.0.1:47865│  sqlite3 .backup → restic backup│
 │ tarefa "VERITAS Monitor" (2 min)         │ ── HTTPS/SSH ─▶ │ (só leitura)                     │
 │ D:\VERITAS-STANDBY (reserva parado)      │                 └────────────────────────────────┘
 │ promote.ps1 → pm2 local + cloudflared    │ ── quick tunnel ──▶ https://*.trycloudflare.com
 └──────────────────────────────────────────┘
```

- **Ferramenta:** restic 0.20 (incremental, com deduplicação, compressão, criptografia e `check`). Na VPS ele lê os arquivos locais. No Xeon, o `rest-server` só aceita **acréscimos** (`--append-only`). Uma VPS comprometida, portanto, não consegue apagar nem reescrever backups. A retenção (`forget`/`prune`) roda só no Xeon, direto no disco.
- **Chave do Xeon na VPS:** `restrict,port-forwarding,permitlisten="127.0.0.1:47865",command=".../veritas-backup-remote.sh"`. Com ela só se roda o script de backup e só se abre o túnel naquela porta.
- **Senha do repositório:** fica só no Xeon (`E:\VERITAS-BACKUP\secrets\restic.pass`, ACL do usuário do serviço). Vai para a VPS pelo stdin do SSH a cada execução e nunca é gravada lá nem aparece na linha de comando.
- **Bancos SQLite:** o snapshot é feito com a API de backup do SQLite (`sqlite3.Connection.backup`) seguida de `quick_check`. O arquivo aberto nunca é copiado. O `manifest.json` guarda as contagens e o sha256 de cada cópia.

### O que entra no backup

| Modo | Frequência | Conteúdo |
|---|---|---|
| `db` | 15 min | `whaticket.sqlite`, `database.sqlite` e `sessions.sqlite` do CRM (snapshot consistente), todos os `.env*`, `dump.pm2`, crontab, manifesto |
| `full` | 1 h | tudo do `db` + `/var/www/VERITAS` inteiro (mídias em `backend/public`, `node_modules` incluídos), `/var/www/veritas-preview`, `/opt/veritas-share`, `/var/digisac_import`, `/etc/nginx`, `/etc/letsencrypt`, `/etc/cron.d`, `/var/spool/cron`, `/root/.pm2` (sem logs), `/etc/hosts`, `/etc/fstab`, `/etc/systemd/system/pm2-root.service`, `/opt/veritas-backup`, lista de pacotes (`dpkg-packages.txt`) |

Ficam fora só os bancos SQLite vivos e seus `-wal`/`-shm` (7 arquivos), que entram pelo snapshot consistente em `/var/backups/veritas-snap`. Conferido em 14/12: o snapshot `full` tem exatamente os mesmos arquivos que a VPS nessas pastas (272.105 + 7 bancos vivos em `/var/www/VERITAS`, 49.915 no preview, 83.478 no digisac_import).

### Retenção e verificação

A retenção e a verificação rodam diariamente, entre 03h e 06h, dentro da tarefa de backup.

- `db`: tudo das últimas 24 h, depois 1 por dia durante 30 dias e 1 por semana durante 13 semanas.
- `full`: 1 por hora durante 24 h, 1 por dia durante 30 dias e 1 por semana durante 13 semanas.
- No PowerShell, `--group-by 'host,tags'` precisa de aspas: sem elas a vírgula vira array e o restic recebe `tags` como ID de snapshot (erro `no matching ID found for prefix "tags"`, corrigido em 14/12).
- `restic check` roda todo dia. Aos domingos ele relê 10% dos dados (`--read-data-subset=10%`).
- O **teste de restauração** é automático, todo domingo às 05:30 (`veritas-restore-test.ps1`). Ele restaura, confere integridade, sha256 e contagens contra o manifesto e compara com a produção.

### Alertas

**Canal principal: WhatsApp do 1722 para o 2539 do dono.** O 1722 é a instância Evolution `disparo-9627`, que roda na VPS. O Xeon chama o forced command com o verbo `alerta` e manda severidade, título e texto pelo stdin. Na VPS, o script repassa ao enviador único `/usr/local/sbin/veritas-alerta`, que tem destino fixo, deduplicação e teto de 10 por hora. A chave da Evolution nunca passa pelo Xeon. Tudo fica em `xeon/alert-common.ps1`.

- **Reserva: ntfy (push).** Vale quando o caminho da VPS falha: VPS fora, enviador ausente ou falha no WhatsApp. O tópico fica em `E:\VERITAS-BACKUP\secrets\config.json`.
- **Limite:** como o 1722 roda na VPS, os avisos de "VPS fora" só saem pelo ntfy. O que sai só pelo ntfy entra na fila `state\alert-pending-wa.txt`. Quando a VPS volta, o aviso "VPS normalizada" vai pelo 1722 com início, fim e duração da queda, junto com essa fila.
- Nenhuma mensagem vai a cliente e os textos não têm segredo.

Os alertas são:

- o backup falhou 2 vezes seguidas;
- os bancos têm mais de 45 min, o full tem mais de 180 min, ou ainda não houve backup;
- o `check` ou o teste de restauração falhou;
- a VPS está fora há cerca de 6 min (com o comando de promoção pronto);
- a VPS voltou;
- houve promoção ou volta.

Os alertas também ficam gravados em `E:\VERITAS-BACKUP\logs\ALERTAS.log`, com canal e código de saída. O painel fica em `E:\VERITAS-BACKUP\painel.html` (atualizado a cada 2 min).

### RPO e RTO medidos (14/12/2026)

| | Valor | Como foi medido |
|---|---|---|
| RPO bancos | ≤ 15 min (0 na promoção com a VPS acessível, pelo backup final depois do fence) | 96/96 execuções ok em 13/12, de 10 a 52 s cada |
| RPO arquivos e mídias | ≤ 1 h | full de hora em hora, 23 a 114 s cada |
| Detecção | ~6 min | monitor a cada 2 min, alerta na 3ª falha |
| RTO, caminho rápido (código igual ao do último sync) | ~3 a 5 min após o comando | bancos 1 min, processos 1 min, túnel 17 s, diagnóstico 0 a 2 min; as mídias novas completam em ~20 min com o sistema no ar |
| RTO, caminho completo (houve deploy depois do último sync) | ~25 a 30 min | sync de arquivos 22 min, mais `npm install` de ~6 min se o lock mudou |
| Domínio `veritas.realess.com.br` | manual | DNS na Joinvix (ver seção DNS) |

## Fase 2: reserva

- **Onde fica:**
  - `D:\VERITAS-STANDBY\restore\var\www\VERITAS`, a árvore restaurada do último full;
  - Node 20.20.2 portátil (a mesma versão da VPS) em `D:\VERITAS-STANDBY\node`;
  - pm2 local (`PM2_HOME=D:\VERITAS-STANDBY\pm2`);
  - `cloudflared` em `D:\VERITAS-STANDBY\bin`.
- **Atualização:** `standby-sync.ps1` roda a cada 4 h (06:30, 10:30 e assim por diante) e, se preciso, no começo da promoção. Ele faz uma restauração incremental (`--overwrite if-newer`, que só compara datas; o `if-changed` relia os 19 GB e levava 43 min) e só reinstala as dependências Windows quando o `package-lock` muda. O lock do backend na produção está fora de sincronia com o `package.json` (`picomatch`), então o `npm ci` é recusado e o script cai para `npm install` na cópia restaurada.
- **Trava sem WhatsApp:** `no-whatsapp-shim.js`, carregado por `NODE_OPTIONS=--require`, faz o `makeWASocket` (whaileys) e o `Client.initialize` (whatsapp-web.js) falharem e, como segunda camada, recusa qualquer conexão de rede para `*.whatsapp.net`, `*.whatsapp.com` e `wa.me`. Assim o backend sobe, faz login e lê tickets, mas não abre sessão de nenhum número. Essa é a regra padrão do `standby-run.ps1`. O WhatsApp só liga com o `PROMOVIDO.flag`, que só o `promote.ps1` cria.

### Comandos (no Xeon)

```powershell
# teste: sobe sem WhatsApp e sem publicar
powershell -File E:\VERITAS-BACKUP\scripts\standby-run.ps1 -Action start
powershell -File E:\VERITAS-BACKUP\scripts\standby-run.ps1 -Action status
powershell -File E:\VERITAS-BACKUP\scripts\standby-run.ps1 -Action stop
powershell -File E:\VERITAS-BACKUP\scripts\standby-smoke.ps1   # com o reserva no ar: login, tickets e mensagens

# promoção (um comando): também existe a tarefa sob demanda "VERITAS Promover"
#   caminho rápido se o git HEAD da produção for igual ao do reserva e o sync tiver < 26 h; -SyncCompleto força o sync
powershell -File E:\VERITAS-BACKUP\scripts\promote.ps1 -ComWhatsApp
#   se a VPS estiver inacessível: desligue-a no painel da Hostinger e acrescente -VpsDesligadaNoPainel

# volta para a VPS (precisa de uma chave de administrador da VPS)
powershell -File E:\VERITAS-BACKUP\scripts\failback.ps1 -AdminKey <chave>            # só confere e mostra o plano
powershell -File E:\VERITAS-BACKUP\scripts\failback.ps1 -AdminKey <chave> -Executar
```

### Trava contra split-brain do WhatsApp

A mesma sessão (as mesmas chaves Signal) rodando em dois lugares derruba o pareamento dos números. Por isso:

1. **VPS acessível por SSH:**
   1. O `promote` executa o fence, que é `pm2 stop veritas-backend veritas-sync-agent` na VPS (só parar: nada de restart nem delete).
   2. Ele confere que o backend parou.
   3. Faz um último backup dos bancos, o que dá RPO zero.
   4. Só depois liga o WhatsApp no Xeon.
2. **VPS inacessível:** do escritório não dá para provar que ela caiu, porque pode ser só o caminho até ela. O WhatsApp só liga com `-VpsDesligadaNoPainel`, ou seja, depois que o dono desligou a VPS no painel da Hostinger (STONITH manual). Sem isso, o Xeon sobe sem WhatsApp, só para consulta.
3. **Xeon promovido com WhatsApp:** se a VPS voltar sozinha com o backend online (por exemplo, `pm2 resurrect` depois de um reboot do provedor), o monitor aplica o fence em até 2 min e avisa. Promovido **sem** WhatsApp (só consulta), o monitor não para nada na VPS: só avisa que ela voltou.
4. **Segunda trava na hora de ligar:** `standby-run.ps1 -WhatsApp` pergunta à VPS (`fence-check`) e recusa ligar se o backend dela estiver online.
5. O fence para `veritas-backend`, `veritas-sync-agent` e `crm-celulares` (o banco do CRM também passa para o Xeon). Nada de restart nem delete.

**Por que a promoção é semiautomática:** o monitor detecta, avisa e deixa o comando pronto, mas não promove sozinho. Uma promoção automática por falso positivo (internet do escritório oscilando, rota até a Hostinger caída) com WhatsApp derrubaria as sessões de mais de 100 números, e sem WhatsApp não adianta. O DNS também precisa de ação manual (ver abaixo).

### DNS

`realess.com.br` usa os DNS da **Joinvix** (`ns1/ns2.joinvix.com.br`), não os da Cloudflare. Por isso a promoção publica o acesso por **Cloudflare quick tunnel**: sem conta, a URL `https://<aleatório>.trycloudflare.com` aparece no log e no alerta. Esse acesso funciona atrás de NAT e mantém a mesma origem para frontend, API e socket.io. Para o domínio `veritas.realess.com.br` apontar para o Xeon, há duas opções:

- **Recomendado:** levar a zona `realess.com.br` para a Cloudflare (plano grátis) e criar um *named tunnel* fixo. Aí a promoção muda o DNS com um comando e o RTO cai para minutos. Isso exige o login do dono na Cloudflare e a troca de NS na Joinvix, e afeta todos os subdomínios.
- **Manual:** no painel da Joinvix, trocar o registro `veritas` para um CNAME do túnel nomeado ou para o IP público do escritório, com encaminhamento de porta 443 no roteador.

### Volta (failback)

Detalhes no cabeçalho de `failback.ps1`. Se a promoção foi **sem** WhatsApp, a VPS continuou primária: a volta só para o reserva e apaga o flag, sem trocar bancos (trocar perderia as mensagens recebidas pela VPS). `-LevarBancosDoXeon` força a troca.

1. A VPS precisa estar de pé com o backend parado.
2. O reserva do Xeon é parado.
3. Os bancos do Xeon recebem um snapshot consistente.
4. As mídias criadas desde a promoção vão num `tar`.
5. Tudo é enviado para `/root/veritas-failback/<data>/`.
6. Os bancos da VPS são guardados em `vps-antes/` e os do Xeon entram no lugar.
7. O `crm-celulares` e o `veritas-sync-agent` da VPS são parados antes da troca (nenhum processo com o banco aberto) e o script roda `pm2 start crm-celulares veritas-backend veritas-sync-agent` e conta as conexões CONNECTED.

As mensagens que chegarem ao WhatsApp durante a janela de troca ficam na fila do WhatsApp e são entregues quando a VPS reconecta. Enquanto o Xeon estiver promovido, a tarefa de backup protege os dados gerados nele (tag `xeon`, host `veritas-xeon`).

## Arquivos

| Arquivo | Onde roda | Papel |
|---|---|---|
| `vps/veritas-backup-remote.sh` | VPS `/opt/veritas-backup/` | forced command: `db`, `full`, `counts`, `fence-check`, `fence CONFIRMO-PARAR-VPS` |
| `xeon/setup-backup.ps1` | Xeon | pastas, ACL, senha, chave, repo, tarefa de backup, exclusão do Defender |
| `xeon/veritas-backup.ps1` | Xeon | orquestrador do backup, retenção, check, alertas |
| `xeon/veritas-restore-test.ps1`, `restore_check.py` | Xeon | teste de restauração |
| `xeon/setup-standby.ps1` | Xeon | tarefas Monitor, Standby Sync, Teste de Restauração, Promover, canal ntfy |
| `xeon/standby-common.ps1`, `standby-sync.ps1`, `standby-run.ps1` | Xeon | reserva |
| `xeon/no-whatsapp-shim.js` | Xeon | trava sem WhatsApp |
| `xeon/standby-smoke.ps1` | Xeon | teste do reserva no ar: usuário temporário só na cópia, login pela API, tickets e mensagens |
| `xeon/promote.ps1`, `monitor.ps1`, `failback.ps1` | Xeon | promoção, monitor e painel, volta |

## Instalação do zero (Xeon novo)

1. Copie `infra/xeon/xeon/*` para uma pasta do Xeon.
2. Baixe o restic e o rest-server em `E:\VERITAS-BACKUP\bin`, conferindo o SHA256.
3. Rode `setup-backup.ps1 -VpsHostKeyFile <known_hosts conferido>`.
4. Instale a chave pública mostrada no `authorized_keys` da VPS com as opções acima.
5. Copie `vps/veritas-backup-remote.sh` para `/opt/veritas-backup/` (modo 700).
6. Instale o restic em `/usr/local/bin` na VPS.
7. Rode `setup-standby.ps1`.

**Guarde uma cópia de `restic.pass` no cofre de senhas do dono:** sem ela o backup não pode ser lido.

## Testes de 14/12/2026

- Retenção: `forget`/`prune` das tags `db` e `full` e `check` sem erros (`-Mode maintenance`, EXIT 0).
- Standby Sync pela tarefa agendada: resultado 0 (restic 22 min, `npm install` 5 min no backend e 1 min no CRM).
- Cobertura: o full tem os mesmos arquivos da VPS em cada pasta. A única diferença são os 7 bancos vivos, que vão pelo snapshot consistente.
- Reserva sem WhatsApp: no ar em 2 min. O `standby-smoke.ps1` fez login, listou 98.383 tickets, leu 20 mensagens e recebeu 200 do frontend. O log do backend mostra o `makeWASocket` bloqueado pela trava. A VPS ficou com 98 CONNECTED antes e depois.
- Trava da promoção: com a VPS saudável, o `promote.ps1` abortou (código 3) sem criar o flag.
- Túnel atrás de NAT: o quick tunnel publicou um servidor descartável. A URL saiu em 7 s e a resposta chegou pela internet em 17 s.
- Alerta: o TESTE do Xeon saiu pelo `veritas-alerta` (1722 para o 2539) com resultado "enviado".
- Não testados, para não derrubar a produção: promoção com WhatsApp (fence) e failback de ponta a ponta. Os dois exigem uma janela combinada com o dono.

## Teste real de troca, 14/12/2026 (22:34 a 23:05, autorizado pelo dono)

**Linha do tempo (horário de Brasília)**

| Hora | Evento |
|---|---|
| 22:08 a 22:33 | Standby Sync (reserva com o mesmo git HEAD da produção, `a03df97`) |
| 22:34:11 | Aviso de início ao dono (1722 para 2539, entregue) e `promote.ps1 -ComWhatsApp -Forcar -Rapido` |
| 22:34:16 | Fence ok: backend, sync-agent e crm-celulares da VPS parados (atendimento fora a partir daqui) |
| 22:34:29 | Backup dos bancos pós-fence (RPO zero, 1.562.263 mensagens) |
| 22:35:49 | Bancos restaurados no Xeon e subida com WhatsApp |
| 22:37:43 | Frontend e backend do Xeon no ar (**3,5 min** após o comando) |
| 22:37 a 22:49 | Sessões conectando uma a uma (fila offline de cada uma); só ~6 de 105 em 12 min; backend sem responder HTTP em 60 s; quick tunnel morreu antes de dar URL |
| 22:49:55 | Teste abortado pelo roteiro: failback |
| 23:04:05 | Snapshot dos bancos do Xeon (ficou 12 min parado disputando disco/RAM com o restore de mídias e o backup local) |
| 23:05:11 | 264 MB enviados à VPS em 29 s; troca de bancos e `pm2 start` |
| 23:05 a 23:11 | VPS: 105 de 105 sessões "Session connected", nenhum Bad MAC |
| 23:14 | Aviso de fim ao dono (entregue) |

**Resultado**

- O atendimento ficou fora por **~31 min**, 1 min acima da janela de 30. Os 12 min de snapshot travado custaram esse tempo.
- **Perda de mensagens:** nenhuma constatada. O Xeon não gravou mensagem nova: o banco ficou igual ao snapshot do fence. Na VPS, não há recebidas com hora dentro da janela, e o tráfego noturno era de 5 mensagens a cada 30 min. Na volta, 105 CONNECTED, igual ao passo (a).
- **Envio e recebimento pelo Xeon:** não testados. O login de teste estourou o tempo limite (backend sem responder) e nenhuma mensagem foi enviada a ninguém.

**Problemas e correções**

1. **4 GB de RAM não comportam o primário com 105 sessões.** Com o reserva no ar sobraram 230 a 330 MB livres, houve paginação, as sessões conectavam em série devagar e o HTTP não respondia. *Não dá para corrigir em software:* para o Xeon ser segunda opção de verdade, precisa de RAM (16 GB recomendado). Até lá ele serve como backup e consulta sem WhatsApp, que foi testada ok.
2. **Backup final pós-fence pulado em silêncio pelo mutex.** Corrigido antes do teste: o `promote` repete até existir snapshot depois do fence.
3. **Failback com aspas na linha de comando do ssh**, que quebraria "Gestão de celulares". Corrigido antes do teste: o `apply.sh` vai como arquivo, com sha256, troca atômica e mesmo dono e modo.
4. **Snapshot do failback parado por 12 min.** Corrigido: o failback agora para a promoção, o backup e os processos restic antes do snapshot, e o `promote` só restaura mídias com `-ComMidias`.
5. **ssh do Windows preso depois do fim do `apply.sh`.** Corrigido: tempo limite e marcador `processos-iniciados`; o `pm2 start` não segura mais a saída.
6. **Data do restic com 9 casas de fração de segundo** e array JSON no PowerShell 5.1. Corrigidos em `Get-LatestDbSnapUtc`.
7. **Backup local do Xeon promovido relia os 19 GB de mídias** e, pelo mutex, travou os backups da VPS por 20 min depois da volta. Corrigido: esse modo agora copia só os bancos.
8. **Quick tunnel:** morreu com o Xeon sem RAM. Com o Xeon ocioso, o mesmo túnel numa tarefa S4U deu URL em 10 s. É consequência do item 1.

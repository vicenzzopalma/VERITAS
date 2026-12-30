# LID e telefone: como o VERITAS aprende o par

O WhatsApp passou a identificar pessoas por LID (`...@lid`). O telefone só aparece em alguns pontos do protocolo. O VERITAS guarda o par em `LidMappings` sempre que ele passa e completa o contato que só tinha LID. Juntar dois contatos da mesma pessoa é opcional e vem desligado.

## Regras

- O que decide se é LID ou telefone é o **sufixo do JID**, nunca a quantidade de dígitos. Há LID com 11, 12 e 13 dígitos.
- LID e telefone vêm sempre do **mesmo papel** (remetente, participante ou destinatário).
- O par é da pessoa, não da conexão: o que uma conexão aprende serve para todas.
- Em conflito, nada é trocado: fica o que já estava, e o caso vai para o log (`lid conflito`).

## De onde vem o par (whaileys 6.5.1)

| Origem | A biblioteca entrega? | O VERITAS lê em |
|---|---|---|
| `sender_pn/lid`, `participant_pn/lid`, `peer_recipient_pn/lid` da mensagem | sim, na chave | `ladosDaChave`, `paresDoNo` |
| `recipient_pn/lid` da mensagem e do recibo | não | nó bruto, `paresDoNo` |
| Participante de grupo (`jid` + `phone_number`) | só no retorno do grupo | nó bruto |
| Resposta do usync no envio e no `onWhatsApp` (telefone para LID) | parcial | nó bruto |
| `phoneNumberToLidMappings` do histórico | descarta | `proto.HistorySync.decode` |
| `pnJid`/`lidJid` da conversa e `userReceipt` da enviada, no histórico | não vira par | `proto.HistorySync.decode` |
| `contactAction.lidJid` e `pnForLidChatAction` (contatos do celular) | descarta | `proto.SyncActionData.decode` |
| `pn_jid` na consulta por LID | não | nó bruto, depois de `perguntarTelefone` |

## Histórico: desligado por padrão

A whaileys 6.5.1 aceita aviso de histórico de qualquer remetente ([GHSA-qvv5-jq5g-4cgg](https://github.com/WhiskeySockets/Baileys/security/advisories/GHSA-qvv5-jq5g-4cgg)) e não informa de quem veio. Um histórico falso poderia ligar o LID de um cliente ao telefone de outra pessoa. Por isso pares e tokens do histórico só são usados com `VERITAS_LID_HISTORICO=1`. Ligue só depois que a biblioteca recusar aviso que não seja do próprio número. As outras fontes não dependem disso: vêm dos atributos que o servidor põe na mensagem ou de dados cifrados pela própria conta.

## Quando o telefone não aparece

A consulta de LID para telefone só responde quando a pessoa compartilhou o número (Baileys, PR 3274). Sem isso o contato continua só com LID, e a resposta sai pelo próprio `@lid`.

A consulta é feita só para quem acabou de escrever: uma vez por LID a cada 7 dias, no máximo uma a cada 30 s e 20 por dia em cada conexão. Não use como varredura: consulta em massa pode bloquear o número.

## Junção de contatos: desligada por padrão

Quando o LID e o telefone da mesma pessoa estão em dois contatos, juntar move conversas e mensagens. Sem `VERITAS_LID_JUNTAR=1` nada é movido nem apagado:

- o par é guardado em `LidMappings`;
- o log `[LID] juntaria (VERITAS_LID_JUNTAR desligada)` traz só ids e contagem, uma linha por par;
- a mensagem nova continua no contato com a conversa mais recente, para não abrir outra.

O contato que só tem LID, sem outro cadastro com o telefone, recebe o telefone mesmo com a junção desligada. Isso não move nada, e o LID continua em `Contacts.lid`.

Com `VERITAS_LID_JUNTAR=1`, cada junção grava antes um diário (`DiarioJuncaoService`) com o estado anterior de tudo que toca. Se o diário não puder ser gravado, não junta. Os arquivos têm dados de contato: ficam em `juncoes-lid/`, ao lado do banco, só para o dono do processo, ou em `VERITAS_LID_JUNTAR_DIR`.

Para desfazer, desligue a variável, reinicie e rode em `backend`:

```sh
npx ts-node --transpile-only src/scripts/desfazerJuncaoLid.ts             # simula
npx ts-node --transpile-only src/scripts/desfazerJuncaoLid.ts --aplicar   # desfaz todas, da mais nova para a mais antiga
```

O que mudou depois da junção não é sobrescrito: mensagem nova fica na conversa que a recebeu.

## Token do contato

O WhatsApp entrega um token por contato (`contacts-tc-token`), e enviar sem ele aumenta a chance de recusa (463). A whaileys 6.5.1 grava pela origem da notificação e procura pelo destino do envio. `TokenContatoService` procura também pela outra forma do mesmo contato, usando só `LidMappings`, e com `VERITAS_LID_HISTORICO=1` guarda os tokens que vêm nas conversas do histórico. Token vencido (cerca de 28 dias) ou telefone com dois LIDs: segue sem token, como antes.

## Variáveis

| Variável | Padrão | Efeito |
|---|---|---|
| `VERITAS_LID_APRENDER` | ligado | `0` desliga a escuta, o completar em segundo plano, a pergunta e a busca do token |
| `VERITAS_LID_PERGUNTAR` | ligado | `0` desliga só a pergunta ao servidor |
| `VERITAS_LID_HISTORICO` | desligado | `1` usa pares e tokens do histórico (ver acima) |
| `VERITAS_LID_JUNTAR` | desligado | `1` junta contatos e conversas da mesma pessoa (ver acima) |
| `VERITAS_LID_JUNTAR_DIR` | `juncoes-lid/` ao lado do banco | pasta do diário |
| `VERITAS_LID_CONFLITO_TRAVA` | ligado | `0` volta a fundir e sobrescrever em conflito |

O log `[LID] pares aprendidos (acumulado)` traz as contagens por origem, sem LID nem telefone.

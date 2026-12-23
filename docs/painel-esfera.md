# Rotas do painel do Esfera (`/internal/painel/*`)

Contrato entre o VERITAS e o painel de atendimento do Esfera. Todos os exemplos são fictícios.

O painel guarda do lado dele a posse da conversa e as não lidas. O VERITAS só entrega mensagens, arquivos e estado, e envia.

## Acesso

| Variável | Efeito |
|---|---|
| `PAINEL_TOKEN` | Token do cabeçalho `x-painel-token`. Sem ela, tudo responde 503. Não tem valor padrão. |
| `PAINEL_CONEXOES` | Ids das conexões liberadas, por vírgula (`10,11`). Vazia por padrão: nada é lido nem enviado. |

As duas são lidas na subida do backend: mudou, precisa reiniciar.

- Chamar direto em `http://127.0.0.1:6002`, de dentro da VPS. IPs aceitos: `127.0.0.1` e `172.16.1.*`.
- O endereço público responde 404 (`frontend/server.js`). O backend também recusa pedido com `x-forwarded-for`, `x-real-ip`, `forwarded` ou `cf-connecting-ip`: o servidor do painel não deve repassar esses cabeçalhos do navegador.
- Cota própria de 600 pedidos por minuto. Passou disso: 429.
- O token fica só no servidor do painel, nunca no navegador.

Todo erro tem este formato, com `codigo` estável:

```json
{ "ok": false, "codigo": "ERR_TOKEN_INVALIDO", "erro": "token inválido" }
```

Exceção: corpo acima de 10 MB responde 413 com `{ "error": "..." }`, antes de chegar à rota.

| Código | HTTP | Quando |
|---|---|---|
| `ERR_ROTA_DESLIGADA` | 503 | Falta `PAINEL_TOKEN` |
| `ERR_ORIGEM_NAO_PERMITIDA` | 403 | IP de fora ou pedido vindo de proxy |
| `ERR_TOKEN_INVALIDO` | 401 | Token ausente ou errado |
| `ERR_MUITAS_REQUISICOES` | 429 | Passou da cota |
| `ERR_DIARIO_INDISPONIVEL` | 503 | O diário de mensagens não foi preparado na subida (ver log) |
| `ERR_INTERNO` | 500 | Falha inesperada. No envio, repetir com a mesma chave |

## 1. Mensagens: `GET /internal/painel/mensagens?cursor=0&limite=200`

Tudo que foi gravado ou mudou depois de `cursor`, em ordem de chegada ao VERITAS. `limite` de 1 a 500, padrão 200.

```json
{
  "ok": true,
  "cursor": 1042,
  "tem_mais": false,
  "mensagens": [
    {
      "cursor": 1041,
      "nova": true,
      "id": "EXEMPLO0001",
      "whatsappId": 10,
      "telefone": "5500900001111",
      "lid": null,
      "nome": "Pessoa Exemplo",
      "sentido": "entrada",
      "autor": null,
      "tipo": "documento",
      "texto": "",
      "hora": "2026-12-23T12:00:00.000Z",
      "entrega": null,
      "arquivo_id": "EXEMPLO0001",
      "arquivo_nome": "comprovante.pdf",
      "responde_a": null,
      "apagada": false
    }
  ]
}
```

Como usar:

1. Comece com `cursor=0`. Grave as mensagens e o `cursor` da resposta na mesma transação do banco do painel.
2. Com `tem_mais: true`, peça a próxima página na hora. Com `false`, espere 2 s.
3. Grave por `id`, substituindo. A mesma mensagem volta com `nova: false` quando muda a entrega, o texto, o arquivo ou a marca de apagada.
4. Depois de uma queda, continue do último cursor gravado.

Observações:

- **O cursor não é a hora.** Mensagem atrasada (celular sem internet, histórico recuperado) aparece com cursor novo e `hora` antiga. Ordene a tela por `hora`.
- O diário começa quando a conexão entra em `PAINEL_CONEXOES`. O histórico anterior não vem. Se ela sair da lista e voltar, o período fora não vem.
- `telefone` e `lid` podem vir juntos ou só um deles. Quando uma conversa só com LID ganha telefone, as mensagens seguintes trazem os dois: use isso para juntar.
- `tipo`: `texto`, `imagem`, `video`, `audio`, `documento`, `figurinha`, `localizacao`, `contato`.
- `entrega` (só em `saida`): `pendente`, `enviando`, `enviada`, `entregue`, `lida`, `ouvida`. O VERITAS não registra recusa do WhatsApp: mensagem que fica em `enviando` merece alerta no painel.
- Mídia com `arquivo_id: null` é arquivo que não baixou.
- `autor` só existe no que saiu por este painel. `null` em `saida` é robô, celular ou tela do VERITAS.
- Grupos e mensagens escondidas no VERITAS não aparecem.
- Erros: `ERR_CURSOR_INVALIDO` e `ERR_LIMITE_INVALIDO` (400); `ERR_CURSOR_ADIANTADO` (409), que só ocorre se o banco do VERITAS for restaurado de uma cópia. Nesse caso, recomece do 0 (a gravação por `id` evita repetição).

## 2. Arquivo: `GET /internal/painel/arquivos/{arquivo_id}`

Devolve o arquivo, com `Content-Type` pelo conteúdo real e o nome no `Content-Disposition`. Aceita `Range`. Use o id com `encodeURIComponent`.

`ERR_ARQUIVO_NAO_ENCONTRADO` (404) vale para id inexistente, mensagem sem arquivo e conexão fora da lista, sem dizer qual.

## 3. Estado: `GET /internal/painel/estado`

```json
{
  "ok": true,
  "agora": "2026-12-23T15:10:00.000Z",
  "backend_desde": "2026-12-23T11:08:00.000Z",
  "conexoes": [
    {
      "whatsappId": 10,
      "nome": "CONEXAO EXEMPLO",
      "situacao": "DISCONNECTED",
      "conectada": false,
      "caiu_em": "2026-12-23T15:00:00.000Z",
      "codigo_queda": 401,
      "voltou_em": "2026-12-23T11:08:20.000Z",
      "ultima_entrada": "2026-12-23T14:58:00.000Z",
      "ultima_saida": "2026-12-23T14:59:00.000Z"
    }
  ]
}
```

- Decida por `conectada`: é o socket aberto agora. `situacao` é o texto do cadastro (`CONNECTED`, `DISCONNECTED`, `OPENING`, `qrcode`) e pode atrasar.
- `caiu_em` e `codigo_queda` são da última queda, mesmo que já tenha voltado. 401 exige novo QR.
- Logo após um reinício (`backend_desde` recente), `conectada: false` é normal por alguns instantes.
- `conectada: true` não prova que recebe. Compare `ultima_saida` com os disparos do Esfera.
- As últimas entrada e saída contam desde que a conexão entrou na lista.

## 4. Envio: `POST /internal/painel/enviar`

```json
{
  "chave": "0b7c1f2e-exemplo-0001",
  "whatsappId": 10,
  "telefone": "5500900001111",
  "autor": "Operador Exemplo",
  "cursor_visto": 1042,
  "tipo": "texto",
  "texto": "Bom dia, tudo bem?"
}
```

| Campo | Regra |
|---|---|
| `chave` | Única por mensagem que o operador mandou. 16 a 100 caracteres: letras, números, `-` e `_`. UUID serve |
| `whatsappId` | Sai só por ela. Nunca há troca de conexão |
| `telefone` ou `lid` | Exatamente um. Telefone com 12 ou 13 dígitos; LID só com os dígitos (14 a 20) |
| `autor` | Quem enviou, até 100 caracteres. Fica gravado |
| `cursor_visto` | O `cursor` da última resposta de mensagens que estava na tela do operador |
| `tipo` | `texto`, `documento`, `imagem`, `video`, `audio` |
| `texto` | Até 3.500 caracteres. Em documento, imagem e vídeo é a legenda, opcional, até 1.000. Áudio não aceita |
| `base64`, `mimetype` | Obrigatórios nos arquivos. Até 7 MB, base64 sem quebra de linha |
| `nome_arquivo` | Obrigatório em documento, com extensão |
| `voz` | `true` manda como mensagem de voz. O áudio precisa ser OGG/Opus |

Tipos aceitos:

- documento: PDF, JPEG, PNG, TXT, DOC, DOCX, XLS, XLSX
- imagem: JPEG, PNG, WebP
- vídeo: MP4, 3GP
- áudio: OGG, MP3, MP4, AAC, AMR. O WebM gravado pelo Chrome precisa ser convertido pelo painel

Resposta:

```json
{ "ok": true, "mensagem_id": "3EB0EXEMPLO", "repetido": false }
```

A mensagem enviada volta em `/mensagens` com esse `id` e o `autor`. Se o destino também for um número conectado no VERITAS, o `id` pode vir com um prefixo numérico (`123_3EB0EXEMPLO`).

### Repetição

Sem resposta ou com `ERR_INTERNO`, repita **com a mesma chave e o mesmo conteúdo**. Se já saiu, volta o mesmo `mensagem_id` com `repetido: true`. Use tempo limite de 90 s no cliente.

### Recusas

| Código | HTTP | Saiu? | O que fazer |
|---|---|---|---|
| `ERR_MENSAGEM_NOVA` | 409 | Não | A pessoa escreveu depois do que o operador viu. Traz `novas` e `cursor`. Mostrar, pedir confirmação e repetir com a mesma chave e o novo `cursor_visto` |
| `ERR_CONEXAO_FORA` | 503 | Não | Mostrar "esperando". Repetir com a mesma chave quando voltar |
| `ERR_ENVIO_INCERTO` | 502 | Talvez | Não reenviar sozinho. Traz `mensagem_id`: se ele aparecer em `/mensagens`, saiu. Repetir a mesma chave só confere, nunca reenvia |
| `ERR_LID_NAO_SUPORTADO` | 409 | Não | A conta dessa conexão não tem LID: responder pelo celular |
| `ERR_CHAVE_REUTILIZADA` | 409 | Não | Chave já usada com outro conteúdo: erro do painel |
| `ERR_CONEXAO_NAO_LIBERADA` | 403 | Não | Fora de `PAINEL_CONEXOES` |
| `ERR_CURSOR_ADIANTADO` | 409 | Não | `cursor_visto` maior que o último cursor |
| `ERR_ARQUIVO_GRANDE` | 413 | Não | Acima de 7 MB |
| `ERR_CHAVE_INVALIDA`, `ERR_AUTOR_INVALIDO`, `ERR_CURSOR_INVALIDO`, `ERR_DESTINO_INVALIDO`, `ERR_TIPO_INVALIDO`, `ERR_TEXTO_INVALIDO`, `ERR_ARQUIVO_INVALIDO`, `ERR_MIMETYPE_INVALIDO`, `ERR_NOME_ARQUIVO_INVALIDO` | 400 | Não | Corrigir o pedido |

A recusa por mensagem nova só olha o que a **pessoa** escreveu, na mesma conexão, por telefone (com ou sem o 9) ou LID. Resposta de robô ou de colega não bloqueia: isso é a posse, que fica no painel.

## Por dentro

- `PainelEventos` é o diário. Dois gatilhos do SQLite (`painel_mensagem_nova` e `painel_mensagem_alterada`) gravam nele na mesma transação de `Messages`. São recriados a cada subida, só para as conexões da lista.
- `PainelEnvios` guarda chave, autor e situação. O id do WhatsApp é escolhido e gravado antes do envio, por isso dá para saber depois de uma queda se a mensagem saiu.
- `PainelConexoes` guarda a última queda e a última volta.

**Para desligar:** esvaziar `PAINEL_CONEXOES` e reiniciar, o que remove os gatilhos. **Nunca apagar `PainelEventos` com os gatilhos ativos:** toda gravação de mensagem dessas conexões falharia.

**Para testar:** `npx jest --coverage=false Painel`, em `backend`.

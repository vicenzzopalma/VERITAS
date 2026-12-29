/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Remendo de segurança da whaileys (backend/scripts/remendo-whaileys), com o messages-recv,
// o chats, o decode e o process-message de verdade. Só a conexão é falsa: os avisos entram
// como nós do servidor e nada sai para a rede.
const mockRede: any = {};
jest.mock("whaileys/lib/Socket/socket", () => ({ makeSocket: () => mockRede.sock }));

import crypto from "crypto";
import { EventEmitter } from "events";
import { Readable } from "stream";
import zlib from "zlib";
import { initAuthCreds, proto } from "whaileys";

const axios = require("axios");
const { DEFAULT_CONNECTION_CONFIG } = require("whaileys/lib/Defaults");
const { makeEventBuffer } = require("whaileys/lib/Utils/event-buffer");
const { getMediaKeys } = require("whaileys/lib/Utils/messages-media");
const { makeMessagesRecvSocket } = require("whaileys/lib/Socket/messages-recv");

const FONE = "5547999991111";
const LID = "200000000000009";
const OUTRO = "5547988887777";
const OUTRO_LID = "300000000000003";
const { Type } = proto.Message.ProtocolMessage;

jest.setTimeout(30000);

// A lib manda um ack quando termina de tratar a mensagem, com ou sem erro.
const esperarAck = async (enviados: any[], id: string): Promise<void> => {
  const fim = Date.now() + 25000;
  while (!enviados.some(n => n.tag === "ack" && n.attrs.id === id)) {
    if (Date.now() > fim) throw new Error(`sem ack de ${id}`);
    // eslint-disable-next-line no-await-in-loop
    await new Promise(r => setTimeout(r, 5));
  }
  await new Promise(r => setTimeout(r, 5));
};

// Servidor falso: na sincronização da conta devolve cada coleção vazia e completa.
const responder = async (iq: any): Promise<any> => {
  const pedidas = iq.content?.[0]?.content || [];
  const content = pedidas.map((c: any) => ({
    tag: "collection",
    attrs: { name: c.attrs.name, version: "0" },
    content: []
  }));
  return { tag: "iq", attrs: {}, content: [{ tag: "sync", attrs: {}, content }] };
};

const montar = (extra: any = {}, me: any = undefined): any => {
  const dados: any = {};
  const keys: any = {
    dados,
    get: async (t: string, ids: string[]) =>
      ids.reduce((r: any, id) => ({ ...r, [id]: dados[t]?.[id] }), {}),
    set: async (d: any) =>
      Object.entries(d).forEach(([t, v]: any) => {
        dados[t] = { ...dados[t], ...v };
      }),
    transaction: async (f: any) => f()
  };
  const creds: any = {
    ...initAuthCreds(),
    me: me || { id: `${FONE}:7@s.whatsapp.net`, lid: `${LID}:7@lid` },
    myAppStateKeyId: "chave-boa",
    accountSyncCounter: 1
  };
  const logger: any = { level: "silent" };
  ["trace", "debug", "info", "warn", "error", "fatal"].forEach(n => {
    logger[n] = jest.fn();
  });
  logger.child = () => logger;
  const ev = makeEventBuffer(logger);
  ev.on("creds.update", (u: any) => Object.assign(creds, u));
  const eventos: any[] = [];
  [
    "messages.upsert",
    "messaging-history.set",
    "messages.pdo-response",
    "contacts.update",
    "chats.update"
  ].forEach(nome => ev.on(nome, (d: any) => eventos.push({ nome, d })));
  const ws: any = new EventEmitter();
  ws.OPEN = 1;
  ws.readyState = 1;
  const enviados: any[] = [];
  const erros: any[] = [];
  const registros: any[] = [];
  const logout = jest.fn(async () => undefined);
  mockRede.sock = {
    ev,
    ws,
    authState: { creds, keys },
    user: creds.me,
    logout,
    generateMessageTag: () => "1",
    sendNode: async (n: any) => enviados.push(n),
    query: responder,
    onUnexpectedError: (e: any) => erros.push(e),
    uploadPreKeys: async () => undefined
  };
  const sock = makeMessagesRecvSocket({
    ...DEFAULT_CONNECTION_CONFIG,
    logger,
    shouldSyncHistoryMessage: () => true,
    registroSeguranca: (r: any) => registros.push(r),
    ...extra
  });
  let n = 0;
  const receber = async (attrs: any, msg: any): Promise<void> => {
    n += 1;
    ws.emit("CB:message", {
      tag: "message",
      attrs: { id: `ID${n}`, t: "1790000000", notify: "Fulano", ...attrs },
      content: [
        {
          tag: "plaintext",
          attrs: {},
          content: proto.Message.encode(proto.Message.fromObject(msg)).finish()
        }
      ]
    });
    await esperarAck(enviados, `ID${n}`);
  };
  const de = (nome: string): any[] => eventos.filter(e => e.nome === nome).map(e => e.d);
  return { sock, ws, creds, keys, eventos, enviados, erros, registros, logout, receber, de };
};

const historico = (texto = "oi", syncType = 3): Buffer =>
  Buffer.from(
    proto.HistorySync.encode(
      proto.HistorySync.fromObject({
        syncType,
        conversations: [
          {
            id: `${OUTRO}@s.whatsapp.net`,
            messages: [
              {
                message: {
                  key: { remoteJid: `${OUTRO}@s.whatsapp.net`, fromMe: true, id: `H-${texto}` },
                  message: { conversation: texto },
                  messageTimestamp: 1790000000
                }
              }
            ]
          }
        ]
      })
    ).finish()
  );

const avisoHistorico = (extra: any = {}): any => ({
  protocolMessage: {
    type: Type.HISTORY_SYNC_NOTIFICATION,
    historySyncNotification: {
      syncType: 3,
      initialHistBootstrapInlinePayload: zlib.deflateSync(historico()),
      ...extra
    }
  }
});
const avisoChaves = (id = "chave-nova"): any => ({
  protocolMessage: {
    type: Type.APP_STATE_SYNC_KEY_SHARE,
    appStateSyncKeyShare: {
      keys: [{ keyId: { keyId: Buffer.from(id) }, keyData: { keyData: Buffer.alloc(32, 1) } }]
    }
  }
});
const avisoReenvio = (): any => ({
  protocolMessage: {
    type: Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE,
    peerDataOperationRequestResponseMessage: {
      peerDataOperationResult: [
        {
          placeholderMessageResendResponse: {
            webMessageInfoBytes: proto.WebMessageInfo.encode(
              proto.WebMessageInfo.fromObject({ key: { id: "X", remoteJid: "a@lid" } })
            ).finish()
          }
        }
      ]
    }
  }
});

const nadaFoiProcessado = (c: any): void => {
  expect(c.de("messaging-history.set")).toHaveLength(0);
  expect(c.de("messages.pdo-response")).toHaveLength(0);
  expect(c.keys.dados["app-state-sync-key"]).toBeUndefined();
  expect(c.creds.myAppStateKeyId).toBe("chave-boa");
  expect(c.creds.processedHistoryMessages).toHaveLength(0);
  expect(c.logout).not.toHaveBeenCalled();
  expect(c.enviados.filter((e: any) => e.attrs.type === "hist_sync")).toHaveLength(0);
};

afterEach(() => jest.restoreAllMocks());

const OUTROS: [string, any][] = [
  ["telefone de outro", { from: `${OUTRO}@s.whatsapp.net` }],
  ["LID de outro", { from: `${OUTRO_LID}@lid` }],
  ["telefone de outro com LID ao lado", { from: `${OUTRO}@s.whatsapp.net`, sender_lid: `${OUTRO_LID}@lid` }],
  ["LID de outro com telefone ao lado", { from: `${OUTRO_LID}@lid`, sender_pn: `${OUTRO}@s.whatsapp.net` }],
  ["LID com os dígitos do nosso telefone", { from: `${FONE}@lid` }],
  ["telefone com os dígitos do nosso LID", { from: `${LID}@s.whatsapp.net` }],
  ["outro aparelho de terceiro, categoria peer", { from: `${OUTRO}:3@s.whatsapp.net`, category: "peer" }],
  ["grupo, outro participante", { from: "123@g.us", participant: `${OUTRO_LID}@lid` }],
  ["conversa direta com participant nosso", { from: `${OUTRO}@s.whatsapp.net`, participant: `${FONE}@s.whatsapp.net` }]
];

describe.each(OUTROS)("aviso interno que não é da nossa conta: %s", (_nome, attrs) => {
  it.each([
    ["histórico", avisoHistorico()],
    ["chaves de sincronização", avisoChaves()],
    ["resposta de reenvio", avisoReenvio()]
  ])("%s é recusado antes de processar", async (_tipo, msg) => {
    const c = montar();
    await c.receber(attrs, msg);
    nadaFoiProcessado(c);
    expect(c.eventos).toHaveLength(0);
    expect(c.registros).toMatchObject([{ evento: "aviso_recusado" }]);
    // telefone e LID não vão para o registro
    expect(JSON.stringify(c.registros)).not.toMatch(/\d{10,}/);
  });
});

describe("mensagem comum", () => {
  it("continua chegando", async () => {
    const c = montar();
    await c.receber({ from: `${OUTRO}@s.whatsapp.net` }, { conversation: "bom dia" });
    expect(c.de("messages.upsert")[0].messages[0].message.conversation).toBe("bom dia");
    expect(c.registros).toHaveLength(0);
  });
});

const NOSSOS: [string, any][] = [
  ["telefone", { from: `${FONE}@s.whatsapp.net`, category: "peer" }],
  ["LID", { from: `${LID}@lid`, category: "peer" }],
  ["telefone com o LID ao lado", { from: `${FONE}@s.whatsapp.net`, sender_lid: `${LID}@lid`, category: "peer" }],
  ["LID com o telefone ao lado", { from: `${LID}@lid`, sender_pn: `${FONE}@s.whatsapp.net`, category: "peer" }],
  ["telefone, com destinatário", { from: `${FONE}@s.whatsapp.net`, recipient: `${FONE}@s.whatsapp.net` }]
];

describe.each(NOSSOS)("aviso interno do nosso celular: %s", (_nome, attrs) => {
  it("histórico passa", async () => {
    const c = montar();
    await c.receber(attrs, avisoHistorico());
    const [h] = c.de("messaging-history.set");
    expect(h.messages[0].message.conversation).toBe("oi");
    expect(c.registros.filter((r: any) => r.evento === "aviso_recusado")).toHaveLength(0);
    expect(c.enviados.filter((e: any) => e.attrs.type === "hist_sync")).toHaveLength(1);
  });

  it("chaves de sincronização passam", async () => {
    const c = montar();
    await c.receber(attrs, avisoChaves());
    const id = Buffer.from("chave-nova").toString("base64");
    expect(c.keys.dados["app-state-sync-key"][id]).toBeTruthy();
    expect(c.creds.myAppStateKeyId).toBe(id);
  });

  it("resposta de reenvio passa", async () => {
    const c = montar();
    await c.receber(attrs, avisoReenvio());
    expect(c.de("messages.pdo-response")[0].messages[0].key.id).toBe("X");
  });
});

// Histórico cifrado como o WhatsApp entrega (AES-CBC + 10 bytes de MAC, que a lib ignora).
const publicarHistorico = (conteudo: Buffer): any => {
  const mediaKey = crypto.randomBytes(32);
  const { cipherKey, iv } = getMediaKeys(mediaKey, "md-msg-hist");
  const aes = crypto.createCipheriv("aes-256-cbc", cipherKey, iv);
  const cifrado = Buffer.concat([aes.update(conteudo), aes.final(), Buffer.alloc(10)]);
  return { mediaKey, cifrado };
};

describe("pareamento novo simulado", () => {
  it.each([
    ["telefone", { from: `${FONE}@s.whatsapp.net`, sender_lid: `${LID}@lid`, category: "peer" }],
    ["LID", { from: `${LID}@lid`, category: "peer" }]
  ])("recebe chaves, histórico embutido e histórico baixado (%s)", async (_n, attrs) => {
    // como sai do pair-success: sem chave, sem contador, e o LID chega no success
    const c = montar({}, { id: `${FONE}:7@s.whatsapp.net` });
    delete c.creds.myAppStateKeyId;
    delete c.creds.accountSyncCounter;
    c.sock.ev.emit("creds.update", { me: { ...c.creds.me, lid: `${LID}:7@lid` } });

    await c.receber(attrs, avisoChaves());
    await c.receber(attrs, avisoHistorico({ syncType: 0 }));
    const { mediaKey, cifrado } = publicarHistorico(zlib.deflateSync(historico("recente")));
    const get = jest.spyOn(axios, "get").mockResolvedValue({ data: Readable.from([cifrado]) });
    await c.receber(
      attrs,
      avisoHistorico({
        initialHistBootstrapInlinePayload: undefined,
        mediaKey,
        directPath: "/v/t62.7118-24/abc?ccb=11"
      })
    );

    expect(c.logout).not.toHaveBeenCalled();
    expect(c.erros).toEqual([]);
    expect(
      c.de("messaging-history.set").map((h: any) => h.messages[0].message.conversation)
    ).toEqual(["oi", "recente"]);
    expect(get.mock.calls[0][0]).toBe("https://mmg.whatsapp.net/v/t62.7118-24/abc?ccb=11");
    expect(c.creds.processedHistoryMessages).toHaveLength(2);
  });
});

describe("limite de tamanho do histórico", () => {
  const nosso = { from: `${LID}@lid`, category: "peer" };
  const acimaDoLimite = (): Buffer => zlib.deflateSync(Buffer.alloc(200 * 1024 * 1024), { level: 9 });

  it("embutido na notificação: para no limite, sem derrubar a conexão", async () => {
    const c = montar();
    await c.receber(nosso, avisoHistorico({ initialHistBootstrapInlinePayload: acimaDoLimite() }));
    expect(c.erros[0]?.output?.statusCode).toBe(413);
    expect(c.de("messaging-history.set")).toHaveLength(0);
    await c.receber(nosso, avisoHistorico());
    expect(c.de("messaging-history.set")).toHaveLength(1);
  });

  it("baixado: para no limite", async () => {
    const c = montar();
    const { mediaKey, cifrado } = publicarHistorico(acimaDoLimite());
    jest.spyOn(axios, "get").mockResolvedValue({ data: Readable.from([cifrado]) });
    await c.receber(
      nosso,
      avisoHistorico({ initialHistBootstrapInlinePayload: undefined, mediaKey, directPath: "/v/x" })
    );
    expect(c.erros[0]?.output?.statusCode).toBe(413);
    expect(c.de("messaging-history.set")).toHaveLength(0);
  });

  it("5 mil mensagens de 10 KB passam", async () => {
    const c = montar();
    const messages = Array.from({ length: 5000 }, (_, i) => ({
      message: {
        key: { remoteJid: `${OUTRO}@s.whatsapp.net`, id: `M${i}` },
        message: { imageMessage: { jpegThumbnail: crypto.randomBytes(10240) } },
        messageTimestamp: 1790000000
      }
    }));
    const grande = Buffer.from(
      proto.HistorySync.encode(
        proto.HistorySync.fromObject({
          syncType: 3,
          conversations: [{ id: `${OUTRO}@s.whatsapp.net`, messages }]
        })
      ).finish()
    );
    await c.receber(
      nosso,
      avisoHistorico({ initialHistBootstrapInlinePayload: zlib.deflateSync(grande, { level: 1 }) })
    );
    expect(c.erros).toEqual([]);
    expect(c.de("messaging-history.set")[0].messages).toHaveLength(5000);
  });
});

describe("endereço da mídia e do histórico", () => {
  const { downloadContentFromMessage } = require("whaileys/lib/Utils/messages-media");
  const mediaKey = Buffer.alloc(32, 3);
  // download que não termina: aqui só interessa o endereço
  const aberto = (): Readable => new Readable({ read: () => undefined });
  const baixar = async (m: any): Promise<any> => downloadContentFromMessage({ mediaKey, ...m }, "image").then(() => "baixou");

  it.each([
    "http://127.0.0.1:8080/x",
    "http://mmg.whatsapp.net/v/x",
    "https://10.0.0.2/x",
    "https://whatsapp.net.exemplo.com/x",
    "https://exemplo.com/mmg.whatsapp.net/x",
    "https://mmg.whatsapp.net@exemplo.com/x",
    "https://mmg.whatsapp.net:8443/x",
    "https://falsowhatsapp.net/x",
    "file:///x"
  ])("não acessa %s", async url => {
    const get = jest.spyOn(axios, "get").mockResolvedValue({ data: aberto() });
    await expect(baixar({ url })).rejects.toThrow("fora do WhatsApp");
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["@exemplo.com/x", ".exemplo.com/x", ":80@exemplo.com/"])(
    "caminho %s não troca o servidor",
    async directPath => {
      const get = jest.spyOn(axios, "get").mockResolvedValue({ data: aberto() });
      await expect(baixar({ directPath })).rejects.toThrow("fora do WhatsApp");
      expect(get).not.toHaveBeenCalled();
    }
  );

  it("endereço estranho com caminho válido usa o servidor do WhatsApp", async () => {
    const get = jest.spyOn(axios, "get").mockResolvedValue({ data: aberto() });
    await baixar({ url: "http://10.0.0.1/x", directPath: "/v/abc" });
    expect(get.mock.calls.map(x => x[0])).toEqual(["https://mmg.whatsapp.net/v/abc"]);
  });

  it.each(["https://mmg.whatsapp.net/v/x?a=1", "https://media-gru1-1.cdn.whatsapp.net/v/x"])(
    "aceita %s",
    async url => {
      const get = jest.spyOn(axios, "get").mockResolvedValue({ data: aberto() });
      await baixar({ url });
      expect(get.mock.calls[0][0]).toBe(url);
    }
  );

  it("redirecionamento só dentro do WhatsApp", async () => {
    const para = (location: string): any =>
      Object.assign(new Error("302"), { response: { status: 302, headers: { location } } });
    const get = jest
      .spyOn(axios, "get")
      .mockRejectedValueOnce(para("https://media.cdn.whatsapp.net/y"))
      .mockRejectedValueOnce(para("http://127.0.0.1/"));
    await expect(baixar({ url: "https://mmg.whatsapp.net/x" })).rejects.toThrow("fora do WhatsApp");
    expect(get.mock.calls.map(x => x[0])).toEqual([
      "https://mmg.whatsapp.net/x",
      "https://media.cdn.whatsapp.net/y"
    ]);
  });

  it("410 e 404 continuam pedindo novo envio ao celular", async () => {
    const erro = Object.assign(new Error("410"), { response: { status: 410, headers: {} } });
    jest.spyOn(axios, "get").mockRejectedValue(erro);
    await expect(baixar({ url: "https://mmg.whatsapp.net/x" })).rejects.toBe(erro);
  });
});

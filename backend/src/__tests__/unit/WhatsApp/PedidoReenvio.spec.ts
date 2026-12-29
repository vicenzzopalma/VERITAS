/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Quem pede o reenvio de uma mensagem: messages-recv, messages-send e buscarMensagem de
// verdade. A rede e a cifra são falsas; o que sairia para o socket fica em `enviados`.
const mockRede: any = {};
jest.mock("whaileys/lib/Socket/socket", () => ({ makeSocket: () => mockRede.sock }));
jest.mock("../../../models/Contact", () => ({
  __esModule: true,
  default: { count: jest.fn(async () => 0) }
}));

import { EventEmitter } from "events";
import NodeCache from "node-cache";
import { initAuthCreds } from "whaileys";
import Contact from "../../../models/Contact";
import { buscarMensagem, guardarMensagem } from "../../../helpers/mensagensReenvio";

const { DEFAULT_CONNECTION_CONFIG } = require("whaileys/lib/Defaults");
const { makeEventBuffer } = require("whaileys/lib/Utils/event-buffer");
const sinal = require("whaileys/lib/Utils/signal");
const { makeMessagesRecvSocket } = require("whaileys/lib/Socket/messages-recv");

const FONE = "5547999991111";
const LID = "200000000000009";
const CONTATO = "5547988887777";
const CONTATO_LID = "300000000000003";
const ESTRANHO = "5547977776666";
const GRUPO = "120363000000000001@g.us";
const contar = Contact.count as jest.Mock;

const usync = (comLid: boolean): any => ({
  [`${FONE}@s.whatsapp.net`]: { lid: comLid && `${LID}@lid`, ids: [0, 7] },
  [`${CONTATO}@s.whatsapp.net`]: { lid: comLid && `${CONTATO_LID}@lid`, ids: [0, 5] },
  [`${ESTRANHO}@s.whatsapp.net`]: { ids: [0] }
});

let conexao = 0;
const cacheDaLib = new NodeCache({ stdTTL: 60, useClones: false });

const conectar = (comLid = true): any => {
  conexao += 1;
  const sessionId = conexao;
  const creds: any = {
    ...initAuthCreds(),
    me: { id: `${FONE}:7@s.whatsapp.net`, lid: `${LID}:7@lid` },
    account: { details: Buffer.from("a"), accountSignatureKey: Buffer.alloc(32), accountSignature: Buffer.alloc(64), deviceSignature: Buffer.alloc(64) }
  };
  const dados: any = {};
  const keys: any = {
    get: async (t: string, ids: string[]) =>
      ids.reduce((r: any, id) => ({ ...r, [id]: dados[t]?.[id] }), {}),
    set: async () => undefined,
    transaction: async (f: any) => f()
  };
  const no = (tag: string, attrs: any = {}, content?: any): any => ({ tag, attrs, content });
  const query = async (iq: any): Promise<any> => {
    if (iq.attrs.xmlns !== "usync") return no("iq");
    const lista = iq.content[0].content[1].content
      .map((u: any) => [u.attrs.jid, usync(comLid)[u.attrs.jid]])
      .filter(([, r]: any) => r)
      .map(([jid, r]: any) =>
        no("user", { jid }, [
          no("devices", {}, [
            no("device-list", {}, r.ids.map((id: number) => no("device", { id: String(id), "key-index": "1" })))
          ]),
          ...(r.lid ? [no("lid", { val: r.lid })] : [])
        ])
      );
    return no("iq", {}, [no("usync", {}, [no("list", {}, lista)])]);
  };
  const logger: any = { level: "silent" };
  ["trace", "debug", "info", "warn", "error", "fatal"].forEach(n => {
    logger[n] = jest.fn();
  });
  logger.child = () => logger;
  const ws: any = new EventEmitter();
  const enviados: any[] = [];
  mockRede.sock = {
    ev: makeEventBuffer(logger),
    ws,
    authState: { creds, keys },
    user: creds.me,
    generateMessageTag: () => "1",
    sendNode: async (n: any) => enviados.push(n),
    query,
    onUnexpectedError: jest.fn(),
    logout: jest.fn(),
    uploadPreKeys: jest.fn()
  };
  const mensagens: any = {};
  const sock = makeMessagesRecvSocket({
    ...DEFAULT_CONNECTION_CONFIG,
    logger,
    msgRetryCounterMap: {},
    sentMessagesCache: cacheDaLib,
    getMessage: (key: any, motivo: any) =>
      buscarMensagem({ sessionId, me: creds.me, store: { messages: mensagens } }, key, motivo)
  });
  const enviar = async (id: string, para = `${CONTATO}@s.whatsapp.net`): Promise<void> => {
    const message = { conversation: `segredo ${id}` };
    await sock.relayMessage(para, message, { messageId: id });
    cacheDaLib.set(id, message);
    guardarMensagem(sessionId, { key: { remoteJid: para, fromMe: true, id }, message } as any);
    enviados.length = 0;
  };
  const pedir = async (id: string, attrs: any): Promise<number> => {
    enviados.length = 0;
    ws.emit("CB:receipt", no("receipt", { id, type: "retry", t: "1", ...attrs }, [no("retry", { count: "1", id })]));
    // a lib confirma o recibo quando termina de tratar o pedido
    const fim = Date.now() + 4000;
    while (!enviados.some(n => n.tag === "ack") && Date.now() < fim) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise(r => setTimeout(r, 5));
    }
    expect(enviados.some(n => n.tag === "ack")).toBe(true);
    return enviados.filter(n => n.tag === "message").length;
  };
  return { sessionId, enviar, pedir, mensagens, creds };
};

beforeEach(() => {
  contar.mockResolvedValue(0);
  cacheDaLib.flushAll();
  jest.spyOn(sinal, "encryptSignalProto").mockResolvedValue({ type: "msg", ciphertext: Buffer.from("x") });
  jest.spyOn(sinal, "parseAndInjectE2ESessions").mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

const QUEM_RECEBEU: [string, any][] = [
  ["celular do contato, pelo telefone", { from: `${CONTATO}@s.whatsapp.net` }],
  ["outro aparelho do contato, pelo telefone", { from: `${CONTATO}:5@s.whatsapp.net` }],
  ["celular do contato, pelo LID", { from: `${CONTATO_LID}@lid` }],
  ["outro aparelho do contato, pelo LID", { from: `${CONTATO_LID}:5@lid` }],
  ["nosso celular, pelo telefone", { from: `${FONE}@s.whatsapp.net`, recipient: `${CONTATO}@s.whatsapp.net` }],
  ["nosso celular, pelo LID", { from: `${LID}@lid`, recipient: `${CONTATO_LID}@lid` }]
];

describe.each([
  ["logo depois do envio", true],
  ["quando o cache da lib já venceu", false]
])("reenvio para quem recebeu, %s", (_n, comCache) => {
  it.each(QUEM_RECEBEU)("%s", async (_q, attrs) => {
    const c = conectar();
    await c.enviar("A1");
    if (!comCache) cacheDaLib.flushAll();
    expect(await c.pedir("A1", attrs)).toBe(1);
  });
});

describe("par LID e telefone que a consulta de aparelhos não trouxe", () => {
  const peloLid = { from: `${CONTATO_LID}:5@lid` };

  it("reenvia quando o cadastro conhece o par", async () => {
    contar.mockResolvedValue(1);
    const c = conectar(false);
    await c.enviar("B1");
    expect(await c.pedir("B1", peloLid)).toBe(1);
    expect(contar.mock.calls[0][0].where.number).toBe(CONTATO);
  });

  it("não reenvia quando ninguém conhece o par", async () => {
    const c = conectar(false);
    await c.enviar("B2");
    expect(await c.pedir("B2", peloLid)).toBe(0);
  });
});

describe("pedido que não deve ser atendido", () => {
  it.each([true, false])("de quem não recebeu a mensagem (cache da lib cheio: %s)", async comCache => {
    const c = conectar();
    await c.enviar("C1");
    if (!comCache) cacheDaLib.flushAll();
    expect(await c.pedir("C1", { from: `${ESTRANHO}@s.whatsapp.net` })).toBe(0);
    expect(await c.pedir("C1", { from: `${CONTATO}@lid` })).toBe(0);
    expect(await c.pedir("C1", { from: GRUPO, participant: `${ESTRANHO}@s.whatsapp.net` })).toBe(0);
  });

  it("mensagem recebida não sai como nossa", async () => {
    const c = conectar();
    const recebida: any = {
      key: { remoteJid: `${CONTATO}@s.whatsapp.net`, fromMe: false, id: "D1" },
      message: { conversation: "recebida" }
    };
    guardarMensagem(c.sessionId, recebida);
    c.mensagens[`${CONTATO}@s.whatsapp.net`] = { get: () => recebida };
    expect(await c.pedir("D1", { from: `${CONTATO}@s.whatsapp.net` })).toBe(0);
  });

  it("recebida com o id de uma enviada não toma o lugar dela", async () => {
    const c = conectar();
    await c.enviar("E1");
    cacheDaLib.flushAll();
    guardarMensagem(c.sessionId, {
      key: { remoteJid: `${CONTATO}@s.whatsapp.net`, fromMe: false, id: "E1" },
      message: { conversation: "recebida" }
    } as any);
    const achada = await buscarMensagem(
      { sessionId: c.sessionId, me: c.creds.me },
      { remoteJid: `${CONTATO}@s.whatsapp.net`, id: "E1" }
    );
    expect(achada).toEqual({ conversation: "segredo E1" });
  });

  it("mensagem enviada por outra conexão", async () => {
    const a = conectar();
    await a.enviar("F1");
    const b = conectar();
    b.creds.me = { id: `${ESTRANHO}:2@s.whatsapp.net`, lid: "400000000000004:2@lid" };
    expect(await b.pedir("F1", { from: `${CONTATO}@s.whatsapp.net` })).toBe(0);
  });
});

describe("leitura do segredo para abrir edição", () => {
  it("acha a mensagem recebida, só na própria conexão", async () => {
    const msg: any = {
      key: { remoteJid: `${CONTATO}@s.whatsapp.net`, fromMe: false, id: "G1" },
      message: { conversation: "original", messageContextInfo: { messageSecret: "abc" } }
    };
    guardarMensagem(901, msg);
    const key = { remoteJid: `${CONTATO}@s.whatsapp.net`, fromMe: false, id: "G1" };
    expect(await buscarMensagem({ sessionId: 901 }, key, "secret")).toEqual(msg.message);
    expect(await buscarMensagem({ sessionId: 902 }, key, "secret")).toBeUndefined();
    expect(await buscarMensagem({ sessionId: 901 }, key)).toBeUndefined();
  });

  it("cai para o store quando o cache não tem", async () => {
    const msg: any = { key: { id: "G2", fromMe: false }, message: { conversation: "x" } };
    const store: any = { messages: { [`${CONTATO}@s.whatsapp.net`]: { get: () => msg } } };
    const key = { remoteJid: `${CONTATO}:5@s.whatsapp.net`, id: "G2" };
    expect(await buscarMensagem({ sessionId: 903, store }, key, "secret")).toEqual(msg.message);
  });
});

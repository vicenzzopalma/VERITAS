// Rotas /internal/painel/* com Express e SQLite de verdade (em memória).
// Só o WhatsApp e o socket.io são falsos. Todos os dados são inventados.
jest.mock("../../../config/database", () => ({
  define: { charset: "utf8mb4", collate: "utf8mb4_bin" },
  dialect: "sqlite",
  storage: ":memory:",
  logging: false
}));
jest.mock("../../../libs/socket", () => {
  const room: any = { to: () => room, emit: () => undefined };
  return { getIO: () => room };
});
// express-rate-limit 7 usa "node:buffer", que o jest 26 não resolve
jest.mock("express-rate-limit", () => ({
  __esModule: true,
  default: () => (_req: any, _res: any, next: any) => next()
}));
const mockGetWbot = jest.fn();
jest.mock("../../../providers/WhatsApp/Implementations/whaileys", () => ({
  getWbot: (id: number) => mockGetWbot(id)
}));

import express from "express";
import fs from "fs";
import path from "path";
import request from "supertest";

import uploadConfig from "../../../config/upload";
import sequelize from "../../../database";
import { prepararDiario } from "../../../helpers/painelDiario";
import { registrarSessaoPainel } from "../../../helpers/painelSessao";
import Contact from "../../../models/Contact";
import HiddenMessage from "../../../models/HiddenMessage";
import LidMapping from "../../../models/LidMapping";
import Message from "../../../models/Message";
import PainelConexao from "../../../models/PainelConexao";
import PainelEnvio from "../../../models/PainelEnvio";
import PainelEvento from "../../../models/PainelEvento";
import Ticket from "../../../models/Ticket";
import Whatsapp from "../../../models/Whatsapp";
import painelRoutes from "../../../routes/painelRoutes";
import CreateMessageService from "../../../services/MessageServices/CreateMessageService";

const TOKEN = "token-ficticio-de-teste";
const FONE = "5500900001111";
const FONE_SEM_9 = "550000001111";
const LID = "100000000000001";
const app = express();
app.use(express.json({ limit: "10mb" }));
app.use(painelRoutes);

const envOriginal = { ...process.env };
let seq = 0;
let tickets: Record<string, Ticket>;
let wbot: any;

const get = (rota: string) =>
  request(app).get(`/internal/painel${rota}`).set("x-painel-token", TOKEN);
const feed = async (cursor = 0, limite = 200) =>
  (await get(`/mensagens?cursor=${cursor}&limite=${limite}`)).body;
const post = (corpo: any) =>
  request(app)
    .post("/internal/painel/enviar")
    .set("x-painel-token", TOKEN)
    .send(corpo);

const pedido = (extra: any = {}) => {
  seq += 1;
  return {
    chave: `pedido-ficticio-${seq}`,
    whatsappId: 10,
    numero_esperado: "5500900009999",
    telefone: FONE,
    autor: "Operador Teste",
    cursor_visto: 0,
    tipo: "texto",
    texto: "Olá",
    ...extra
  };
};

const chega = async (ticket: Ticket, extra: any = {}) => {
  seq += 1;
  return CreateMessageService({
    messageData: {
      id: `MSG${seq}`,
      ticketId: ticket.id,
      contactId: ticket.contactId,
      body: "oi",
      mediaType: "chat",
      fromMe: false,
      ack: 0,
      createdAt: new Date("2026-12-23T12:00:00.000Z"),
      ...extra
    }
  });
};

const abrir = (id: number) => registrarSessaoPainel(id, { connection: "open" });

beforeAll(async () => {
  await sequelize.sync({ force: true });
});

beforeEach(async () => {
  process.env = {
    ...envOriginal,
    PAINEL_TOKEN: TOKEN,
    PAINEL_CONEXOES: "10,11",
    PAINEL_ENVIO: "1",
    PAINEL_DESDE: ""
  };
  await prepararDiario();
  for (const m of [
    Message,
    Ticket,
    Contact,
    Whatsapp,
    LidMapping,
    HiddenMessage,
    PainelEnvio,
    PainelConexao
  ] as any[]) {
    await m.destroy({ where: {} });
  }
  // Só o diário não é apagado no uso real; aqui, zera para o cursor recomeçar.
  await PainelEvento.destroy({ where: {} });

  await Whatsapp.bulkCreate([
    { id: 10, name: "CONEXAO A", status: "CONNECTED" },
    { id: 11, name: "CONEXAO B", status: "DISCONNECTED" },
    { id: 12, name: "FORA DA LISTA", status: "CONNECTED" }
  ] as any);
  const fone = await Contact.create({ name: "Pessoa Um", number: FONE } as any);
  const lid = await Contact.create({
    name: "Pessoa Dois",
    number: LID,
    lid: `${LID}@lid`
  } as any);
  const novo = (contactId: number, whatsappId: number) =>
    Ticket.create({ contactId, whatsappId, status: "pending" } as any);
  tickets = {
    a: await novo(fone.id, 10),
    b: await novo(fone.id, 11),
    fora: await novo(fone.id, 12),
    lid: await novo(lid.id, 10)
  };

  wbot = {
    user: { id: "5500900009999:1@s.whatsapp.net", lid: "200000000000009:1@lid" },
    getUSyncDevices: jest.fn(async () => [
      { user: "5500900009999" },
      { user: LID, isLid: true }
    ]),
    sendMessage: jest.fn(async (_jid, _c, opcoes) => ({
      key: { id: opcoes.messageId }
    }))
  };
  mockGetWbot.mockReset();
  mockGetWbot.mockReturnValue(wbot);
  await abrir(10);
});

afterAll(async () => {
  process.env = envOriginal;
  await sequelize.close();
});

describe("acesso", () => {
  it("sem PAINEL_TOKEN a rota fica desligada", async () => {
    delete process.env.PAINEL_TOKEN;
    const r = await get("/estado");
    expect([r.status, r.body.codigo]).toEqual([503, "ERR_ROTA_DESLIGADA"]);
  });

  it.each([[undefined], ["errado"], [`${TOKEN}x`]])(
    "recusa token %s em todas as rotas",
    async token => {
      const pedidos = [
        request(app).get("/internal/painel/mensagens?cursor=0"),
        request(app).get("/internal/painel/arquivos/X"),
        request(app).get("/internal/painel/estado"),
        request(app).post("/internal/painel/enviar").send(pedido())
      ];
      for (const p of pedidos) {
        if (token) p.set("x-painel-token", token);
        const r = await p;
        expect([r.status, r.body.codigo]).toEqual([401, "ERR_TOKEN_INVALIDO"]);
      }
      expect(wbot.sendMessage).not.toHaveBeenCalled();
    }
  );

  it.each(["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded"])(
    "recusa pedido que passou por proxy (%s), mesmo com token certo",
    async cabecalho => {
      const r = await get("/estado").set(cabecalho, "203.0.113.7");
      expect([r.status, r.body.codigo]).toEqual([
        403,
        "ERR_ORIGEM_NAO_PERMITIDA"
      ]);
    }
  );
});

describe("lista vazia", () => {
  beforeEach(async () => {
    process.env.PAINEL_CONEXOES = "";
    await prepararDiario();
  });

  it("não lê, não envia, não baixa e não toca na gravação de mensagens", async () => {
    await chega(tickets.a, { id: "ARQ", mediaUrl: "x.pdf" });
    expect(await PainelEvento.count()).toBe(0);
    const [gatilhos] = await sequelize.query(
      "SELECT name FROM sqlite_master WHERE type = 'trigger'"
    );
    expect(gatilhos).toEqual([]);
    expect(await feed()).toEqual({
      ok: true,
      cursor: 0,
      tem_mais: false,
      mensagens: []
    });
    expect((await get("/estado")).body.conexoes).toEqual([]);
    expect((await get("/arquivos/ARQ")).status).toBe(404);
    const r = await post(pedido());
    expect([r.status, r.body.codigo]).toEqual([
      403,
      "ERR_CONEXAO_NAO_LIBERADA"
    ]);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
  });
});

describe("mensagens por cursor", () => {
  it("devolve só conexões da lista, com os campos do contrato", async () => {
    await chega(tickets.fora);
    await chega(tickets.a, { id: "M1", body: "bom dia" });
    await chega(tickets.lid, { id: "M2" });
    const p = await feed();
    expect(p.mensagens.map((m: any) => m.id)).toEqual(["M1", "M2"]);
    expect(p.mensagens[0]).toEqual({
      cursor: expect.any(Number),
      nova: true,
      id: "M1",
      whatsappId: 10,
      telefone: FONE,
      lid: null,
      nome: "Pessoa Um",
      sentido: "entrada",
      autor: null,
      tipo: "texto",
      texto: "bom dia",
      hora: "2026-12-23T12:00:00.000Z",
      entrega: null,
      arquivo_id: null,
      arquivo_nome: null,
      responde_a: null,
      apagada: false
    });
    expect(p.mensagens[1]).toMatchObject({ telefone: null, lid: LID });
    expect(await feed(p.cursor)).toMatchObject({
      cursor: p.cursor,
      mensagens: []
    });
  });

  it("mensagem atrasada, com hora antiga, ainda aparece depois do cursor", async () => {
    await chega(tickets.a);
    const { cursor } = await feed();
    await chega(tickets.a, {
      id: "ATRASADA",
      createdAt: new Date("2026-12-01T00:00:00.000Z")
    });
    const p = await feed(cursor);
    expect(p.mensagens.map((m: any) => m.id)).toEqual(["ATRASADA"]);
  });

  it("pagina sem perder nem repetir", async () => {
    for (let i = 0; i < 7; i += 1) {
      await chega(i % 3 === 2 ? tickets.fora : tickets.a, { id: `P${i}` });
    }
    const vistos: string[] = [];
    let cursor = 0;
    let voltas = 0;
    let mais = true;
    while (mais) {
      const p = await feed(cursor, 2);
      vistos.push(...p.mensagens.map((m: any) => m.id));
      cursor = p.cursor;
      mais = p.tem_mais;
      voltas += 1;
    }
    expect(vistos).toEqual(["P0", "P1", "P3", "P4", "P6"]);
    expect(voltas).toBe(3);
  });

  it("mudança de entrega volta no cursor; regravar igual não gera evento", async () => {
    await chega(tickets.a, { id: "S1", fromMe: true, ack: 1 });
    const { cursor } = await feed();
    await chega(tickets.a, { id: "S1", fromMe: true, ack: 1 });
    expect((await feed(cursor)).mensagens).toEqual([]);
    await Message.update({ ack: 2 }, { where: { id: "S1" } });
    await Message.update({ ack: 3 }, { where: { id: "S1" } });
    const p = await feed(cursor);
    expect(p.mensagens).toHaveLength(1);
    expect(p.mensagens[0]).toMatchObject({
      id: "S1",
      nova: false,
      sentido: "saida",
      entrega: "entregue"
    });
  });

  it("não mostra mensagem escondida", async () => {
    await chega(tickets.a, { id: "ESC" });
    await HiddenMessage.create({ id: "ESC", reason: "teste" } as any);
    expect((await feed()).mensagens).toEqual([]);
  });

  it("reinício mantém o diário e o cursor", async () => {
    await chega(tickets.a, { id: "ANTES" });
    const { cursor } = await feed();
    await prepararDiario();
    await chega(tickets.a, { id: "DEPOIS" });
    expect((await feed(cursor)).mensagens.map((m: any) => m.id)).toEqual([
      "DEPOIS"
    ]);
  });

  it("recusa cursor inválido, limite inválido e cursor adiantado", async () => {
    for (const q of ["", "?cursor=-1", "?cursor=abc", "?cursor=1.5"]) {
      const r = await get(`/mensagens${q}`);
      expect([r.status, r.body.codigo]).toEqual([400, "ERR_CURSOR_INVALIDO"]);
    }
    for (const l of ["0", "501", "x"]) {
      const r = await get(`/mensagens?cursor=0&limite=${l}`);
      expect([r.status, r.body.codigo]).toEqual([400, "ERR_LIMITE_INVALIDO"]);
    }
    const r = await get("/mensagens?cursor=999999999");
    expect([r.status, r.body.codigo]).toEqual([409, "ERR_CURSOR_ADIANTADO"]);
  });

  it("a consulta anda pela chave primária", async () => {
    const [plano]: any = await sequelize.query(
      `EXPLAIN QUERY PLAN SELECT id, mensagemId, whatsappId, nova FROM PainelEventos
        WHERE id > 5 AND id <= 9 AND +whatsappId IN (10,11) ORDER BY id LIMIT 200`
    );
    expect(plano).toHaveLength(1);
    expect(plano[0].detail).toMatch(/INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/);
  });
});

describe("carga inicial (PAINEL_DESDE)", () => {
  const DESDE = "2026-12-23T00:00:00-03:00";
  const em = (iso: string) => ({ createdAt: new Date(iso) });
  const ids = async (cursor = 0) =>
    (await feed(cursor)).mensagens.map((m: any) => m.id);

  // Mensagens gravadas antes de o painel existir.
  beforeEach(async () => {
    jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-24T21:10:00Z"));
    process.env.PAINEL_CONEXOES = "";
    await prepararDiario();
    await chega(tickets.a, { id: "C3", ...em("2026-12-23T15:00:00.000Z") });
    await chega(tickets.a, { id: "VESPERA", ...em("2026-12-23T02:59:59.999Z") });
    await chega(tickets.a, { id: "C1", ...em("2026-12-23T03:00:00.000Z") });
    await chega(tickets.b, { id: "C2", ...em("2026-12-23T04:00:00.000Z") });
    await chega(tickets.fora, { id: "FORA", ...em("2026-12-23T04:00:00.000Z") });
    process.env.PAINEL_CONEXOES = "10,11";
    process.env.PAINEL_DESDE = DESDE;
  });
  afterEach(() => jest.restoreAllMocks());

  it("nasce com as mensagens desde a data, só da lista, por ordem de hora", async () => {
    await prepararDiario();
    expect(await ids()).toEqual(["C1", "C2", "C3"]);
  });

  it("reiniciar não repete a carga", async () => {
    await prepararDiario();
    const { cursor } = await feed();
    await prepararDiario();
    expect((await feed()).cursor).toBe(cursor);
    await chega(tickets.a, { id: "NOVA" });
    await prepararDiario();
    expect(await ids(cursor)).toEqual(["NOVA"]);
  });

  it("conexão que entra depois é carregada; a que volta recupera o período fora", async () => {
    process.env.PAINEL_CONEXOES = "10";
    await prepararDiario();
    expect(await ids()).toEqual(["C1", "C3"]);
    process.env.PAINEL_CONEXOES = "11";
    await prepararDiario();
    await chega(tickets.a, { id: "DURANTE" });
    const { cursor } = await feed();
    process.env.PAINEL_CONEXOES = "10,11";
    await prepararDiario();
    expect(await ids(cursor)).toEqual(["DURANTE"]);
    expect((await ids()).sort()).toEqual(["C1", "C2", "C3", "DURANTE"]);
  });

  it.each(["", "ontem", "2026-12-23", "2026-12-23T00:00:00"])(
    "sem data válida com fuso (%s) não carrega, mas o diário funciona",
    async valor => {
      process.env.PAINEL_DESDE = valor;
      await prepararDiario();
      expect(await ids()).toEqual([]);
      await chega(tickets.a, { id: "NOVA" });
      expect(await ids()).toEqual(["NOVA"]);
    }
  );

  it("nunca volta mais de 31 dias", async () => {
    await chega(tickets.a, { id: "ANTIGA", ...em("2026-11-20T12:00:00.000Z") });
    process.env.PAINEL_DESDE = "2020-01-01T00:00:00Z";
    await prepararDiario();
    expect(await ids()).toEqual(["VESPERA", "C1", "C2", "C3"]);
  });

  it("falha na carga não derruba o diário", async () => {
    jest
      .spyOn(PainelConexao, "findAll")
      .mockRejectedValueOnce(new Error("falha de teste") as never);
    await prepararDiario();
    await chega(tickets.a, { id: "NOVA" });
    expect(await ids()).toEqual(["NOVA"]);
    await prepararDiario();
    expect((await ids()).sort()).toEqual(["C1", "C2", "C3", "NOVA"]);
  });
});

describe("arquivo", () => {
  const gravado = "boleto_teste.aB3xZ.pdf";
  const caminho = path.join(uploadConfig.directory, gravado);

  beforeAll(() => {
    fs.mkdirSync(uploadConfig.directory, { recursive: true });
    fs.writeFileSync(caminho, "%PDF-1.4 teste");
  });
  afterAll(() => fs.unlinkSync(caminho));

  const midia = (id: string) => ({
    id,
    body: gravado,
    mediaUrl: gravado,
    mediaType: "document"
  });

  it("baixa pelo id que veio na mensagem", async () => {
    await chega(tickets.a, midia("DOC1"));
    const [m] = (await feed()).mensagens;
    expect(m).toMatchObject({
      tipo: "documento",
      texto: "",
      arquivo_id: "DOC1",
      arquivo_nome: "boleto_teste.pdf"
    });
    const r = await get(`/arquivos/${m.arquivo_id}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(r.headers["content-disposition"]).toBe(
      'attachment; filename="boleto_teste.pdf"'
    );
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body.toString()).toBe("%PDF-1.4 teste");
  });

  it("nega conexão fora da lista, mensagem sem arquivo, escondida e inexistente", async () => {
    await chega(tickets.fora, midia("DOC2"));
    await chega(tickets.a, { id: "TXT" });
    await chega(tickets.a, midia("DOC3"));
    await HiddenMessage.create({ id: "DOC3", reason: "teste" } as any);
    for (const id of ["DOC2", "TXT", "DOC3", "NADA", "..%2F..%2Fpackage.json"]) {
      const r = await get(`/arquivos/${id}`);
      expect([id, r.status]).toEqual([id, 404]);
    }
  });
});

describe("estado", () => {
  it("traz queda com hora e código, últimas mensagens e início do backend", async () => {
    await chega(tickets.a, { createdAt: new Date("2026-12-23T13:00:00.000Z") });
    await chega(tickets.a, { createdAt: new Date("2026-12-01T13:00:00.000Z") });
    await chega(tickets.a, {
      fromMe: true,
      createdAt: new Date("2026-12-23T14:00:00.000Z")
    });
    const cair = (id: number, codigo: number, em: string) =>
      registrarSessaoPainel(
        id,
        {
          connection: "close",
          lastDisconnect: { error: { output: { statusCode: codigo } } }
        },
        new Date(em)
      );
    await abrir(11);
    await cair(11, 428, "2026-12-23T15:00:00.000Z");
    await cair(11, 401, "2026-12-23T15:00:05.000Z");
    await cair(12, 401, "2026-12-23T15:00:05.000Z");

    const r = await get("/estado");
    expect(new Date(r.body.backend_desde).getTime()).toBeLessThan(Date.now());
    expect(r.body.conexoes).toEqual([
      expect.objectContaining({
        whatsappId: 10,
        nome: "CONEXAO A",
        situacao: "CONNECTED",
        conectada: true,
        numero_conectado: "5500900009999",
        caiu_em: null,
        codigo_queda: null,
        ultima_entrada: "2026-12-23T13:00:00.000Z",
        ultima_saida: "2026-12-23T14:00:00.000Z"
      }),
      expect.objectContaining({
        whatsappId: 11,
        conectada: false,
        numero_conectado: null,
        caiu_em: "2026-12-23T15:00:00.000Z",
        codigo_queda: 401,
        ultima_entrada: null
      })
    ]);
    expect(await PainelConexao.count({ where: { whatsappId: 12 } })).toBe(0);
  });
});

describe("envio", () => {
  it.each([undefined, "", "0", "true"])(
    "com PAINEL_ENVIO %s responde 403 sem tocar no WhatsApp; a leitura segue",
    async valor => {
      if (valor === undefined) delete process.env.PAINEL_ENVIO;
      else process.env.PAINEL_ENVIO = valor;
      const r = await post(pedido());
      expect([r.status, r.body.codigo]).toEqual([403, "ERR_ENVIO_DESLIGADO"]);
      expect(mockGetWbot).not.toHaveBeenCalled();
      expect(await PainelEnvio.count()).toBe(0);
      expect((await feed()).ok).toBe(true);
      expect((await get("/estado")).body.envio_ligado).toBe(false);
    }
  );

  it("envia só pela conexão pedida, grava o autor e ele volta na mensagem", async () => {
    const r = await post(pedido());
    expect(r.body).toEqual({
      ok: true,
      mensagem_id: expect.stringMatching(/^3EB0/),
      repetido: false
    });
    expect(new Set(mockGetWbot.mock.calls.map(c => c[0]))).toEqual(
      new Set([10])
    );
    expect(wbot.sendMessage).toHaveBeenCalledWith(
      `${FONE}@s.whatsapp.net`,
      { text: "Olá" },
      { messageId: r.body.mensagem_id }
    );
    await chega(tickets.a, { id: r.body.mensagem_id, fromMe: true, ack: 1 });
    const [m] = (await feed()).mensagens;
    expect(m).toMatchObject({ autor: "Operador Teste", sentido: "saida" });
  });

  it("repetir a chave não duplica, nem em paralelo", async () => {
    const p = pedido();
    const juntos = await Promise.all([post(p), post(p), post(p)]);
    const depois = await post(p);
    const ids = [...juntos, depois].map(r => r.body.mensagem_id);
    expect(new Set(ids).size).toBe(1);
    expect(depois.body.repetido).toBe(true);
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("pedido já enviado responde igual mesmo com mensagem nova ou conexão fora", async () => {
    const p = pedido();
    const primeiro = await post(p);
    await chega(tickets.a);
    await registrarSessaoPainel(10, { connection: "close" });
    const r = await post(p);
    expect(r.body).toEqual({ ...primeiro.body, repetido: true });
  });

  it("a mesma chave com outro conteúdo é recusada", async () => {
    const p = pedido();
    await post(p);
    const r = await post({ ...p, texto: "outro" });
    expect([r.status, r.body.codigo]).toEqual([409, "ERR_CHAVE_REUTILIZADA"]);
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("erro incerto não reenvia, e o eco confirma depois", async () => {
    wbot.sendMessage.mockRejectedValueOnce(new Error("timeout"));
    const p = pedido();
    const r1 = await post(p);
    expect([r1.status, r1.body.codigo]).toEqual([502, "ERR_ENVIO_INCERTO"]);
    expect((await post(p)).body.codigo).toBe("ERR_ENVIO_INCERTO");
    await chega(tickets.a, { id: r1.body.mensagem_id, fromMe: true });
    expect((await post(p)).body).toEqual({
      ok: true,
      mensagem_id: r1.body.mensagem_id,
      repetido: true
    });
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("processo que caiu no meio do envio também não reenvia", async () => {
    const p = pedido();
    await post(p);
    await PainelEnvio.update({ estado: "enviando" }, { where: {} });
    expect((await post(p)).body.codigo).toBe("ERR_ENVIO_INCERTO");
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("conexão fechada antes de escrever (428) permite tentar com a mesma chave", async () => {
    wbot.sendMessage.mockRejectedValueOnce({ output: { statusCode: 428 } });
    const p = pedido();
    const r = await post(p);
    expect([r.status, r.body.codigo]).toEqual([503, "ERR_CONEXAO_FORA"]);
    expect((await post(p)).body).toMatchObject({ ok: true, repetido: false });
    const ids = wbot.sendMessage.mock.calls.map((c: any) => c[2].messageId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("recusa se a pessoa escreveu depois do cursor visto, e aceita após ver", async () => {
    await chega(tickets.a);
    const visto = (await feed()).cursor;
    await chega(tickets.a);
    const p = pedido({ cursor_visto: visto });
    const r = await post(p);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ codigo: "ERR_MENSAGEM_NOVA", novas: 1 });
    expect(wbot.sendMessage).not.toHaveBeenCalled();
    const ok = await post({ ...p, cursor_visto: r.body.cursor });
    expect(ok.body.ok).toBe(true);
  });

  it("não recusa por outra conversa, outra conexão, saída nossa ou mudança de entrega", async () => {
    await chega(tickets.a, { id: "VELHA" });
    const { cursor } = await feed();
    await chega(tickets.lid);
    await chega(tickets.b);
    await chega(tickets.a, { fromMe: true });
    await Message.update({ ack: 3 }, { where: { id: "VELHA" } });
    const r = await post(pedido({ cursor_visto: cursor }));
    expect(r.body.ok).toBe(true);
  });

  it("reconhece a mesma pessoa sem o 9 e por LID ligado ao telefone", async () => {
    await chega(tickets.a);
    const sem9 = await post(pedido({ telefone: FONE_SEM_9 }));
    expect(sem9.body.codigo).toBe("ERR_MENSAGEM_NOVA");

    const { cursor } = await feed();
    await LidMapping.create({ lid: LID, phoneNumber: FONE_SEM_9 } as any);
    await chega(tickets.lid);
    const porFone = await post(pedido({ cursor_visto: cursor }));
    expect(porFone.body.codigo).toBe("ERR_MENSAGEM_NOVA");

    const depois = (await feed()).cursor;
    await chega(tickets.a);
    const porLid = await post(
      pedido({ telefone: undefined, lid: LID, cursor_visto: depois })
    );
    expect(porLid.body.codigo).toBe("ERR_MENSAGEM_NOVA");
  });

  it("envia para conversa só com LID, se a conta também tem LID", async () => {
    const p = { telefone: undefined, lid: LID };
    expect((await post(pedido(p))).body.ok).toBe(true);
    expect(wbot.sendMessage.mock.calls[0][0]).toBe(`${LID}@lid`);
    wbot.user.lid = undefined;
    const r = await post(pedido(p));
    expect([r.status, r.body.codigo]).toEqual([409, "ERR_LID_NAO_SUPORTADO"]);
  });

  it("completa o LID dos aparelhos da conta antes de enviar para @lid", async () => {
    const aparelhos = [{ user: "5500900009999" }, { user: LID, isLid: true }];
    wbot.getUSyncDevices.mockResolvedValueOnce(aparelhos);
    const r = await post(pedido({ telefone: undefined, lid: LID }));
    expect(r.body.ok).toBe(true);
    expect(aparelhos[0]).toMatchObject({ lid: "200000000000009", isLid: true });
    expect(wbot.getUSyncDevices.mock.invocationCallOrder[0]).toBeLessThan(
      wbot.sendMessage.mock.invocationCallOrder[0]
    );
  });

  it.each([
    ["LID sem aparelho", [{ user: "5500900009999" }]],
    [
      "aparelho que não volta com LID",
      [{ user: LID, isLid: true }, { user: "5500900007777" }]
    ]
  ])("%s: recusa sem gravar nem enviar, e a chave segue livre", async (_n, lista) => {
    wbot.getUSyncDevices.mockResolvedValueOnce(lista);
    const p = pedido({ telefone: undefined, lid: LID });
    const r = await post(p);
    expect([r.status, r.body.codigo]).toEqual([409, "ERR_LID_NAO_SUPORTADO"]);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
    expect(await PainelEnvio.count()).toBe(0);
    expect((await post(p)).body).toMatchObject({ ok: true, repetido: false });
    expect(wbot.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["conexão fechada", { output: { statusCode: 428 } }, 503, "ERR_CONEXAO_FORA"],
    ["outro erro", new Error("timeout"), 500, "ERR_INTERNO"]
  ])("consulta do LID com %s não grava nem envia", async (_n, erro, status, codigo) => {
    wbot.getUSyncDevices.mockRejectedValueOnce(erro);
    const r = await post(pedido({ telefone: undefined, lid: LID }));
    expect([r.status, r.body.codigo]).toEqual([status, codigo]);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
    expect(await PainelEnvio.count()).toBe(0);
  });

  it("telefone não faz a consulta do LID", async () => {
    expect((await post(pedido())).body.ok).toBe(true);
    expect(wbot.getUSyncDevices).not.toHaveBeenCalled();
  });

  it.each([
    ["outro número", { id: "5500900008888:3@s.whatsapp.net" }, "5500900008888"],
    ["sem número", undefined, null]
  ])("recusa se a conexão está com %s", async (_nome, user, conectado) => {
    wbot.user = user;
    const r = await post(pedido());
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      codigo: "ERR_NUMERO_DIVERGENTE",
      numero_conectado: conectado
    });
    expect(wbot.sendMessage).not.toHaveBeenCalled();
    expect(await PainelEnvio.count()).toBe(0);
  });

  it("o 9 a mais ou a menos não conta como número divergente", async () => {
    const r = await post(pedido({ numero_esperado: "550000009999" }));
    expect(r.body.ok).toBe(true);
  });

  it("desligado, recusa corpo vazio antes de validar", async () => {
    process.env.PAINEL_ENVIO = "";
    const r = await post({});
    expect([r.status, r.body.codigo]).toEqual([403, "ERR_ENVIO_DESLIGADO"]);
  });

  it("conexão fora da lista ou caída nunca usa outra", async () => {
    const fora = await post(pedido({ whatsappId: 12 }));
    expect([fora.status, fora.body.codigo]).toEqual([
      403,
      "ERR_CONEXAO_NAO_LIBERADA"
    ]);
    await registrarSessaoPainel(11, { connection: "close" });
    const caida = await post(pedido({ whatsappId: 11 }));
    expect([caida.status, caida.body.codigo]).toEqual([
      503,
      "ERR_CONEXAO_FORA"
    ]);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
    expect(await PainelEnvio.count()).toBe(0);
  });

  const base64 = Buffer.from("conteudo").toString("base64");
  const dados = Buffer.from("conteudo");

  it.each([
    [
      {
        tipo: "documento",
        mimetype: "application/pdf",
        nome_arquivo: "a.pdf",
        texto: "segue"
      },
      {
        document: dados,
        mimetype: "application/pdf",
        fileName: "a.pdf",
        caption: "segue"
      }
    ],
    [
      { tipo: "imagem", mimetype: "image/png", texto: undefined },
      { image: dados, mimetype: "image/png", caption: undefined }
    ],
    [
      { tipo: "video", mimetype: "video/mp4", texto: "" },
      { video: dados, mimetype: "video/mp4", caption: undefined }
    ],
    [
      {
        tipo: "audio",
        mimetype: "audio/ogg; codecs=opus",
        voz: true,
        texto: undefined
      },
      { audio: dados, mimetype: "audio/ogg; codecs=opus", ptt: true }
    ]
  ])("envia arquivo %#", async (extra, conteudo) => {
    const r = await post(pedido({ base64, ...extra }));
    expect(r.body.ok).toBe(true);
    expect(wbot.sendMessage.mock.calls[0][1]).toEqual(conteudo);
  });

  it.each([
    [{ chave: "curta" }, "ERR_CHAVE_INVALIDA"],
    [{ numero_esperado: undefined }, "ERR_NUMERO_ESPERADO_INVALIDO"],
    [{ numero_esperado: 5500900009999 }, "ERR_NUMERO_ESPERADO_INVALIDO"],
    [{ autor: " " }, "ERR_AUTOR_INVALIDO"],
    [{ cursor_visto: undefined }, "ERR_CURSOR_INVALIDO"],
    [{ cursor_visto: 999999999 }, "ERR_CURSOR_ADIANTADO"],
    [{ telefone: "5500" }, "ERR_DESTINO_INVALIDO"],
    [{ telefone: undefined }, "ERR_DESTINO_INVALIDO"],
    [{ lid: LID }, "ERR_DESTINO_INVALIDO"],
    [{ tipo: "constructor" }, "ERR_TIPO_INVALIDO"],
    [{ tipo: undefined }, "ERR_TIPO_INVALIDO"],
    [{ texto: "  " }, "ERR_TEXTO_INVALIDO"],
    [{ tipo: "imagem", mimetype: "image/png" }, "ERR_ARQUIVO_INVALIDO"],
    [
      { tipo: "imagem", mimetype: "image/svg+xml", base64 },
      "ERR_MIMETYPE_INVALIDO"
    ],
    [
      {
        tipo: "documento",
        mimetype: "application/pdf",
        nome_arquivo: "../a.pdf",
        base64
      },
      "ERR_NOME_ARQUIVO_INVALIDO"
    ],
    [
      { tipo: "audio", mimetype: "audio/ogg", base64 },
      "ERR_TEXTO_INVALIDO"
    ],
    [
      {
        tipo: "video",
        mimetype: "video/mp4",
        base64: "A".repeat(9.9 * 1024 * 1024)
      },
      "ERR_ARQUIVO_GRANDE"
    ]
  ])("recusa pedido inválido %#", async (extra, codigo) => {
    const r = await post(pedido(extra));
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.body.codigo).toBe(codigo);
    expect(wbot.sendMessage).not.toHaveBeenCalled();
  });
});

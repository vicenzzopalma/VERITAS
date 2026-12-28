import { EventEmitter } from "events";
import { deflateSync } from "zlib";
import { Sequelize } from "sequelize-typescript";
import { proto } from "whaileys";

const mockEmit = jest.fn();
jest.mock("../../../libs/socket", () => {
  const io: any = { emit: (...a: any[]) => mockEmit(...a) };
  io.to = () => io;
  return { getIO: () => io };
});
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }
}));

/* eslint-disable import/first */
import AuditSendLog from "../../../models/AuditSendLog";
import Contact from "../../../models/Contact";
import ContactCustomField from "../../../models/ContactCustomField";
import HiddenMessage from "../../../models/HiddenMessage";
import LidMapping from "../../../models/LidMapping";
import Message from "../../../models/Message";
import MessageInteraction from "../../../models/MessageInteraction";
import Queue from "../../../models/Queue";
import QuickAnswer from "../../../models/QuickAnswer";
import SharedConversationLink from "../../../models/SharedConversationLink";
import Ticket from "../../../models/Ticket";
import User from "../../../models/User";
import UserQueue from "../../../models/UserQueue";
import UserSectorPermission from "../../../models/UserSectorPermission";
import Whatsapp from "../../../models/Whatsapp";
import WhatsappQueue from "../../../models/WhatsappQueue";
import CreateOrUpdateContactService from "../../../services/ContactServices/CreateOrUpdateContactService";
import { consolidarConversas } from "../../../services/ContactServices/FundirContatosService";
import {
  aprenderPares,
  completarPendentes,
  ligarAprendizado,
  paresPendentes,
  perguntarTelefone,
  _resetAprendizadoParaTestes
} from "../../../services/WbotServices/LidAprendizadoService";
import {
  resolveLidToPhoneNumber,
  saveLidMapping
} from "../../../services/WbotServices/LidResolutionService";
import {
  conflitosRegistrados,
  _resetConflitosParaTestes
} from "../../../helpers/lidConflitos";

const sequelize = new Sequelize({
  dialect: "sqlite",
  storage: ":memory:",
  logging: false,
  models: [
    AuditSendLog,
    Contact,
    ContactCustomField,
    HiddenMessage,
    LidMapping,
    Message,
    MessageInteraction,
    Queue,
    QuickAnswer,
    SharedConversationLink,
    Ticket,
    User,
    UserQueue,
    UserSectorPermission,
    Whatsapp,
    WhatsappQueue
  ]
} as any);

// Números fictícios (DDD 00 não existe). Cada teste usa um par novo: o cache é do processo.
let n = 0;
let LID = "";
let TEL = "";
const lidJid = () => `${LID}@lid`;
const telJid = () => `${TEL}@s.whatsapp.net`;

const contatoSoLid = (extra: any = {}) =>
  Contact.create({ name: LID, number: LID, lid: lidJid(), ...extra } as any);
const conversa = (contactId: number, extra: any = {}) =>
  Ticket.create({ contactId, whatsappId: 1, status: "pending", ...extra } as any);
const mensagem = (id: string, ticketId: number, contactId: number) =>
  Message.create({ id, ticketId, contactId, body: id } as any);

describe("aprendizado do par LID e telefone (banco em memória)", () => {
  beforeAll(async () => {
    await sequelize.sync({ force: true });
    await Whatsapp.create({ id: 1, name: "a", status: "CONNECTED" } as any);
    await Whatsapp.create({ id: 2, name: "b", status: "CONNECTED" } as any);
  });
  afterAll(() => sequelize.close());

  beforeEach(() => {
    n += 1;
    LID = `1000000000${String(n).padStart(5, "0")}`;
    TEL = `55009${String(n).padStart(8, "0")}`;
    _resetConflitosParaTestes();
    _resetAprendizadoParaTestes();
    mockEmit.mockReset();
    delete process.env.VERITAS_LID_CONFLITO_TRAVA;
    delete process.env.VERITAS_LID_APRENDER;
    delete process.env.VERITAS_LID_PERGUNTAR;
  });

  const aprender = async () => {
    await aprenderPares([{ lid: lidJid(), telefone: telJid() }], 7, "teste");
    return completarPendentes();
  };

  it("grava o par com a conexão e completa o contato que só tinha LID, no mesmo id", async () => {
    const c = await contatoSoLid();
    const t = await conversa(c.id);
    expect(await aprender()).toBe(1);
    await c.reload();
    expect(c).toMatchObject({ number: TEL, lid: lidJid() });
    expect((await t.reload()).contactId).toBe(c.id);
    expect(await LidMapping.findByPk(LID)).toMatchObject({
      phoneNumber: TEL,
      whatsappId: 7
    });
    // CreateOrUpdate depois não zera mais a conexão nem duplica
    await CreateOrUpdateContactService({
      name: "Ana",
      number: TEL,
      lid: lidJid(),
      isGroup: false
    });
    expect((await LidMapping.findByPk(LID))?.whatsappId).toBe(7);
    expect(await Contact.count({ where: { lid: lidJid() } })).toBe(1);
  });

  it("LID curto não é telefone: contato completado e nada gravado com o LID no lugar do número", async () => {
    LID = `100000${String(n).padStart(6, "0")}`; // 12 dígitos
    const c = await CreateOrUpdateContactService({
      name: "Bia",
      number: LID,
      lid: lidJid(),
      isGroup: false
    });
    expect(await resolveLidToPhoneNumber(lidJid())).toBeNull();
    expect(await LidMapping.count({ where: { phoneNumber: LID } })).toBe(0);
    expect(await aprender()).toBe(1);
    expect((await c.reload()).number).toBe(TEL);
    expect(await resolveLidToPhoneNumber(lidJid())).toBe(TEL);
    expect(conflitosRegistrados()).toEqual([]);
  });

  it("telefone já cadastrado: junta contatos e conversas sem perder mensagem", async () => {
    const real = await Contact.create({ name: TEL, number: TEL } as any);
    const so = await contatoSoLid({ name: "Carla" });
    await ContactCustomField.create({ name: "x", value: "y", contactId: so.id } as any);
    const antiga = await conversa(real.id, { status: "closed" });
    await mensagem(`r${n}`, antiga.id, real.id);
    const nova = await conversa(so.id, {
      status: "open",
      unreadMessages: 2,
      lastMessage: "oi"
    });
    await mensagem(`s${n}`, nova.id, so.id);
    const outraConexao = await conversa(so.id, { whatsappId: 2 });

    expect(await aprender()).toBe(1);
    expect(await Contact.findByPk(so.id)).toBeNull();
    expect(await real.reload()).toMatchObject({ lid: lidJid(), name: "Carla" });
    expect(await ContactCustomField.count({ where: { contactId: real.id } })).toBe(1);

    await consolidarConversas(real.id, [nova.id, outraConexao.id]);
    const restam = await Ticket.findAll({ where: { contactId: real.id }, order: ["id"] });
    expect(restam.map(t => t.id)).toEqual([nova.id, outraConexao.id]);
    expect(restam[0]).toMatchObject({ status: "open", unreadMessages: 2, lastMessage: "oi" });
    const msgs = await Message.findAll({ where: { ticketId: nova.id } });
    expect(msgs.map(m => [m.id, m.contactId]).sort()).toEqual([
      [`r${n}`, real.id],
      [`s${n}`, real.id]
    ]);
    expect(mockEmit).toHaveBeenCalledWith("ticket", {
      action: "delete",
      ticketId: antiga.id
    });
  });

  it("conversa que chega no meio da troca não é apagada junto com o contato antigo", async () => {
    const real = await Contact.create({ name: "H", number: TEL } as any);
    const so = await contatoSoLid();
    await conversa(so.id);
    let tardia: Ticket | undefined;
    const update = Message.update.bind(Message) as any;
    const espiao = jest
      .spyOn(Message, "update")
      .mockImplementationOnce((async (...args: any[]) => {
        tardia = await conversa(so.id);
        await mensagem(`t${n}`, tardia.id, so.id);
        return update(...args);
      }) as any);
    await aprender();
    espiao.mockRestore();
    expect(await Contact.findByPk(so.id)).not.toBeNull();
    expect(await Message.findByPk(`t${n}`)).toMatchObject({ ticketId: tardia?.id });
    expect((await real.reload()).lid).toBeFalsy();
    // na vez seguinte termina
    await CreateOrUpdateContactService({
      name: "H",
      number: TEL,
      lid: lidJid(),
      isGroup: false
    });
    expect(await Contact.findByPk(so.id)).toBeNull();
    expect((await tardia?.reload())?.contactId).toBe(real.id);
    expect((await real.reload()).lid).toBe(lidJid());
  });

  it("juntar não faz a conversa subir na lista", async () => {
    const real = await Contact.create({ name: "I", number: TEL } as any);
    const so = await contatoSoLid();
    const t = await conversa(so.id);
    const velha = new Date("2026-01-01T00:00:00Z");
    await t.update({ updatedAt: velha } as any, { silent: true } as any);
    await sequelize.query(
      `UPDATE Tickets SET updatedAt = '2026-01-01 00:00:00.000 +00:00' WHERE id = ${t.id}`
    );
    await aprender();
    await t.reload();
    expect(t.contactId).toBe(real.id);
    expect(+new Date(t.updatedAt)).toBe(+velha);
  });

  it("dois atendentes com a conversa aberta: não junta as conversas", async () => {
    const real = await Contact.create({ name: "D", number: TEL } as any);
    await sequelize.query("PRAGMA foreign_keys = OFF");
    const a = await conversa(real.id, { status: "open", userId: 1 });
    const b = await conversa(real.id, { status: "open", userId: 2 });
    await consolidarConversas(real.id, [b.id]);
    await sequelize.query("PRAGMA foreign_keys = ON");
    expect(await Ticket.count({ where: { id: [a.id, b.id] } })).toBe(2);
  });

  it("mesma pessoa cadastrada sem o 9º dígito: junta em vez de duplicar", async () => {
    const semNove = `5500${TEL.slice(5)}`.replace(/^55000/, "55008");
    TEL = `55009${semNove.slice(4)}`;
    const real = await Contact.create({ name: "E", number: semNove } as any);
    await contatoSoLid();
    await CreateOrUpdateContactService({
      name: "E",
      number: TEL,
      lid: lidJid(),
      isGroup: false
    });
    expect(await Contact.count({ where: { number: [semNove, TEL, LID] } })).toBe(1);
    expect((await real.reload()).lid).toBe(lidJid());
  });

  it("LID que já tem outro telefone: registra uma vez e não troca nada", async () => {
    await LidMapping.create({ lid: LID, phoneNumber: TEL, whatsappId: 1 } as any);
    const c = await Contact.create({ name: "F", number: TEL, lid: lidJid() } as any);
    const outro = [{ lid: lidJid(), telefone: "5500988887777@s.whatsapp.net" }];
    await aprenderPares(outro, 1, "teste");
    await aprenderPares(outro, 1, "teste");
    await completarPendentes();
    expect((await LidMapping.findByPk(LID))?.phoneNumber).toBe(TEL);
    expect((await c.reload()).number).toBe(TEL);
    expect(conflitosRegistrados()).toHaveLength(1);
    expect(conflitosRegistrados()[0]).toMatchObject({
      origem: "mapeamento_divergente",
      bloqueado: true
    });
  });

  it("telefone que já tem outro LID: guarda o segundo par, não funde os contatos", async () => {
    const real = await Contact.create({
      name: "G",
      number: TEL,
      lid: "300000000000003@lid"
    } as any);
    const so = await contatoSoLid();
    await aprender();
    expect((await real.reload()).lid).toBe("300000000000003@lid");
    expect((await so.reload()).number).toBe(LID);
    expect(await resolveLidToPhoneNumber(lidJid())).toBe(TEL);
    expect(conflitosRegistrados()[0].origem).toBe("telefone_com_outro_lid");
  });

  it("dois telefones ao mesmo tempo para o mesmo LID: o segundo não sobrescreve", async () => {
    const r = await Promise.all([
      saveLidMapping(lidJid(), TEL),
      saveLidMapping(lidJid(), "5500977776666")
    ]);
    expect(r).toEqual(["novo", "conflito"]);
    expect((await LidMapping.findByPk(LID))?.phoneNumber).toBe(TEL);
  });

  it("ouve o socket e o histórico real da whaileys, sem alterar o decode", async () => {
    const wbot = { ws: new EventEmitter(), query: jest.fn() };
    ligarAprendizado(wbot, 9);
    wbot.ws.emit("CB:message", {
      tag: "message",
      attrs: { from: "1@lid", recipient: lidJid(), recipient_pn: telJid() }
    });
    expect(await resolveLidToPhoneNumber(lidJid())).toBe(TEL);
    expect(() => wbot.ws.emit("CB:iq", null)).not.toThrow();

    const inline = deflateSync(
      proto.HistorySync.encode(
        proto.HistorySync.fromObject({
          syncType: proto.HistorySync.HistorySyncType.RECENT,
          conversations: [{ id: "400000000000004@lid" }],
          phoneNumberToLidMappings: [
            {
              lidJid: "400000000000004@lid",
              pnJid: "5500944444444@s.whatsapp.net"
            }
          ]
        })
      ).finish()
    );
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const lib = require("whaileys/lib/Utils/history");
    const receber = async () => {
      const dados = await lib.downloadAndProcessHistorySyncNotification(
        { initialHistBootstrapInlinePayload: inline },
        {}
      );
      expect(dados.chats).toHaveLength(1);
      await paresPendentes();
    };
    // Por padrão não aprende: a biblioteca não garante que o histórico veio do nosso celular.
    await receber();
    expect(await resolveLidToPhoneNumber("400000000000004@lid")).toBeNull();

    process.env.VERITAS_LID_HISTORICO = "1";
    await receber();
    delete process.env.VERITAS_LID_HISTORICO;
    expect(await resolveLidToPhoneNumber("400000000000004@lid")).toBe(
      "5500944444444"
    );
    expect(wbot.query).not.toHaveBeenCalled();
  });

  it("VERITAS_LID_APRENDER=0 não liga nada", () => {
    process.env.VERITAS_LID_APRENDER = "0";
    const ws = new EventEmitter();
    ligarAprendizado({ ws }, 1);
    expect(ws.eventNames()).toEqual([]);
  });

  describe("pergunta ao servidor", () => {
    const wbot = () => ({
      generateMessageTag: () => "1",
      query: jest.fn(async () => ({ tag: "iq", attrs: {}, content: [] }))
    });
    const recebida = (jid = lidJid()) => ({ remoteJid: jid });
    const HORA = 3600 * 1000;
    const T0 = Date.UTC(2026, 0, 1);

    it("uma vez por LID, com intervalo e teto diário por conexão", async () => {
      const w = wbot();
      const varias = await Promise.all(
        [1, 2, 3].map(() => perguntarTelefone(recebida(), w, 1, T0))
      );
      expect(varias.filter(Boolean)).toHaveLength(1);
      expect(await perguntarTelefone(recebida(), w, 1, T0 + HORA)).toBe(false);
      const outro = "500000000000005@lid";
      expect(await perguntarTelefone(recebida(outro), w, 1, T0 + 1000)).toBe(false);
      expect(await perguntarTelefone(recebida(outro), w, 1, T0 + 60000)).toBe(true);
      for (let i = 0; i < 40; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await perguntarTelefone(
          recebida(`6000000000000${10 + i}@lid`),
          w,
          1,
          T0 + (i + 2) * 60000
        );
      }
      expect(w.query).toHaveBeenCalledTimes(20);
    });

    it("não pergunta em mensagem nossa, em grupo, com telefone na chave ou já conhecido", async () => {
      const w = wbot();
      await saveLidMapping(lidJid(), TEL);
      const desconhecido = "700000000000007@lid";
      const chaves = [
        recebida(),
        { remoteJid: desconhecido, fromMe: true },
        { remoteJid: desconhecido, senderPn: telJid() },
        { remoteJid: "120363000000000001@g.us", participantLid: desconhecido },
        { remoteJid: telJid() }
      ];
      for (const chave of chaves) {
        // eslint-disable-next-line no-await-in-loop
        expect(await perguntarTelefone(chave, w, 3, T0)).toBe(false);
      }
      process.env.VERITAS_LID_PERGUNTAR = "0";
      expect(await perguntarTelefone(recebida(desconhecido), w, 3, T0)).toBe(false);
      expect(w.query).not.toHaveBeenCalled();
    });
  });
});

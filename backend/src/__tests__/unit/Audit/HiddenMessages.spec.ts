/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Mensagens escondidas (HiddenMessages): roda as consultas reais dos serviços
// num SQLite em memória e confere que nenhuma tela devolve a mensagem escondida.

const mockEmit = jest.fn();

jest.mock("../../../config/database", () => ({
  define: { charset: "utf8mb4", collate: "utf8mb4_bin" },
  dialect: "sqlite",
  storage: ":memory:",
  logging: false
}));
jest.mock("../../../config/upload", () => ({
  __esModule: true,
  default: { directory: require("os").tmpdir() }
}));
jest.mock("../../../libs/socket", () => {
  const room: any = { to: () => room, emit: (...a: any[]) => mockEmit(...a) };
  return { getIO: () => room };
});
jest.mock("../../../providers/WhatsApp/Implementations/whaileys", () => ({
  getSessionStatus: () => null,
  getSession: () => undefined
}));
jest.mock("../../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  }
}));

let sequelize: any;
let Message: any;
let HiddenMessage: any;
let ListMessagesService: any;
let ListAuditMessagesService: any;
let SearchGlobalAuditService: any;
let ListAuditChatsService: any;
let ListAuditDevicesService: any;
let ExportAuditService: any;
let ListTicketsService: any;
let CreateMessageService: any;

const day = (iso: string) => new Date(iso);
const master = { id: 1, profile: "admin_master" } as any;

const step = { name: "" };

beforeAll(async () => {
  try {
    step.name = "require";
    sequelize = require("../../../database").default;
    Message = require("../../../models/Message").default;
    HiddenMessage = require("../../../models/HiddenMessage").default;
    ListMessagesService =
      require("../../../services/MessageServices/ListMessagesService").default;
    ListAuditMessagesService =
      require("../../../services/AuditServices/ListAuditMessagesService").default;
    SearchGlobalAuditService =
      require("../../../services/AuditServices/SearchGlobalAuditService").default;
    ListAuditChatsService =
      require("../../../services/AuditServices/ListAuditChatsService").default;
    ListAuditDevicesService =
      require("../../../services/AuditServices/ListAuditDevicesService").default;
    ExportAuditService =
      require("../../../services/AuditServices/ExportAuditService").default;
    ListTicketsService =
      require("../../../services/TicketServices/ListTicketsService").default;
    CreateMessageService =
      require("../../../services/MessageServices/CreateMessageService").default;

    step.name = "sync";
    await sequelize.sync();
    const Whatsapp = require("../../../models/Whatsapp").default;
    const Contact = require("../../../models/Contact").default;
    const Ticket = require("../../../models/Ticket").default;

    step.name = "seed";
    await Whatsapp.create({
      id: 1,
      name: "CONEXAO A",
      status: "CONNECTED",
      sector: "Junior"
    });
    await Contact.create({ id: 1, name: "Contato B", number: "5547900001111" });
    await Ticket.create({
      id: 1,
      status: "pending",
      contactId: 1,
      whatsappId: 1,
      lastMessage: "antiga alfa"
    });

    const base = { ticketId: 1, contactId: 1, ack: 3 };
    await Message.bulkCreate([
      {
        ...base,
        id: "M-ANTIGA",
        body: "antiga alfa",
        fromMe: false,
        createdAt: day("2026-12-04T16:00:00Z")
      },
      {
        ...base,
        id: "M-OCULTA-1",
        body: "hoje segredo alfa",
        fromMe: true,
        createdAt: day("2026-12-07T17:07:00Z")
      },
      {
        ...base,
        id: "M-OCULTA-2",
        body: "hoje segredo apagada",
        fromMe: false,
        isDeleted: true,
        createdAt: day("2026-12-07T17:10:00Z")
      },
      {
        ...base,
        id: "M-DEPOIS",
        body: "depois beta",
        fromMe: false,
        quotedMsgId: "M-OCULTA-1",
        createdAt: day("2026-12-08T12:00:00Z")
      }
    ]);
  } catch (e: any) {
    throw new Error(`setup(${step.name}): ${e?.message} SQL=${e?.sql}`);
  }
});

afterAll(async () => {
  if (sequelize) await sequelize.close();
});

const hide = async () => {
  await HiddenMessage.bulkCreate([
    { id: "M-OCULTA-1", ticketId: 1, reason: "teste" },
    { id: "M-OCULTA-2", ticketId: 1, reason: "teste" }
  ]);
};
const unhide = async () => {
  await HiddenMessage.destroy({ where: { reason: "teste" } });
};

describe("sem nada escondido (tabela vazia) nada muda", () => {
  it("atendimento e Auditoria mostram as 4 mensagens", async () => {
    const tk = await ListMessagesService({ ticketId: "1" });
    expect(tk.count).toBe(4);
    const depois = tk.messages.find((m: any) => m.id === "M-DEPOIS");
    expect(depois.quotedMsg?.id).toBe("M-OCULTA-1");

    const au = await ListAuditMessagesService({ user: master, ticketId: 1 });
    expect(au.count).toBe(4);
    expect(au.totalDeleted).toBe(1);

    const busca = await SearchGlobalAuditService({
      user: master,
      search: "segredo",
      mode: "message"
    });
    expect(busca.length).toBe(2);
  });
});

describe("com mensagens escondidas", () => {
  beforeAll(hide);
  afterAll(unhide);

  it("atendimento (GET /messages/:ticketId) não devolve nem cita a escondida", async () => {
    const { messages, count } = await ListMessagesService({ ticketId: "1" });
    expect(messages.map((m: any) => m.id)).toEqual(["M-ANTIGA", "M-DEPOIS"]);
    expect(count).toBe(2);
    const depois = messages.find((m: any) => m.id === "M-DEPOIS");
    expect(depois.quotedMsg).toBeNull();
  });

  it("Auditoria: conversa, filtro de apagadas e busca na conversa", async () => {
    const all = await ListAuditMessagesService({ user: master, ticketId: 1 });
    expect(all.messages.map((m: any) => m.id)).toEqual([
      "M-ANTIGA",
      "M-DEPOIS"
    ]);
    expect(all.totalDeleted).toBe(0);

    const deleted = await ListAuditMessagesService({
      user: master,
      ticketId: 1,
      onlyDeleted: "true"
    });
    expect(deleted.count).toBe(0);

    const busca = await ListAuditMessagesService({
      user: master,
      whatsappId: 1,
      search: "segredo"
    });
    expect(busca.count).toBe(0);

    const periodo = await ListAuditMessagesService({
      user: master,
      whatsappId: 1,
      startDate: "2026-12-07T00:00:00Z",
      endDate: "2026-12-07T23:59:59Z"
    });
    expect(periodo.count).toBe(0);
  });

  it("Auditoria: busca global por mensagem e contagens por contato", async () => {
    expect(
      await SearchGlobalAuditService({
        user: master,
        search: "segredo",
        mode: "message"
      })
    ).toEqual([]);
    const alfa = await SearchGlobalAuditService({
      user: master,
      search: "alfa",
      mode: "message"
    });
    expect(alfa.map((r: any) => r.messageId)).toEqual(["M-ANTIGA"]);

    const contato = await SearchGlobalAuditService({
      user: master,
      search: "Contato B",
      mode: "contact"
    });
    expect(contato[0].totalMessages).toBe(2);
    expect(contato[0].deletedMessages).toBe(0);
  });

  it("Auditoria: lista de conversas e de aparelhos não contam a escondida", async () => {
    const chats = await ListAuditChatsService({ whatsappId: 1 });
    expect(chats.chats[0].totalMessages).toBe(2);
    expect(chats.chats[0].deletedMessages).toBe(0);

    const devices = await ListAuditDevicesService({ user: master });
    expect(devices[0].totalMessages).toBe(2);
    expect(devices[0].deletedMessages).toBe(0);
  });

  it("laudo (exportação) não inclui a escondida", async () => {
    const res = await ExportAuditService({ ticketId: 1, format: "json" });
    const data = JSON.parse(res.data);
    expect(data.totalMessagesInPeriod).toBe(2);
    expect(res.data).not.toContain("segredo");
  });

  it("busca de tickets não carrega o corpo da escondida", async () => {
    // "alfa" casa o ticket pelo lastMessage e está numa antiga e numa escondida
    const res = await ListTicketsService({
      searchParam: "alfa",
      showAll: "true",
      userId: "999",
      queueIds: []
    });
    expect(res.tickets.length).toBe(1);
    const json = res.tickets[0].toJSON() as any;
    expect((json.messages || []).map((m: any) => m.id)).toEqual(["M-ANTIGA"]);
    expect(JSON.stringify(json)).not.toContain("segredo");
  });

  it("regravar a escondida não emite para as telas; mensagem nova emite", async () => {
    mockEmit.mockClear();
    await CreateMessageService({
      messageData: {
        id: "M-OCULTA-1",
        ticketId: 1,
        contactId: 1,
        body: "hoje segredo alfa",
        fromMe: true
      }
    });
    expect(mockEmit).not.toHaveBeenCalled();

    await CreateMessageService({
      messageData: {
        id: "M-NOVA",
        ticketId: 1,
        contactId: 1,
        body: "nova gama",
        fromMe: false
      }
    });
    expect(mockEmit).toHaveBeenCalledTimes(1);
    await Message.destroy({ where: { id: "M-NOVA" } });
  });
});

describe("reverter = apagar as linhas de HiddenMessages", () => {
  it("as mensagens voltam a aparecer", async () => {
    await hide();
    await unhide();
    const { count } = await ListMessagesService({ ticketId: "1" });
    expect(count).toBe(4);
  });
});

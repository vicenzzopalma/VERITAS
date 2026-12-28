import fs from "fs";
import path from "path";

const mockSend = jest.fn();
const mockMedia = jest.fn();
const mockDelete = jest.fn();
const mockFindMessage = jest.fn();
jest.mock("../../../providers/WhatsApp", () => ({
  whatsappProvider: {
    sendMessage: (...a: any[]) => mockSend(...a),
    sendMedia: (...a: any[]) => mockMedia(...a),
    deleteMessage: (...a: any[]) => mockDelete(...a)
  }
}));
jest.mock("../../../models/Message", () => ({
  __esModule: true,
  default: { findByPk: (...a: any[]) => mockFindMessage(...a) }
}));
jest.mock("../../../models/Ticket", () => ({ __esModule: true, default: {} }));

import { jidDoContato } from "../../../helpers/contactJid";
import SendWhatsAppMessage from "../../../services/WbotServices/SendWhatsAppMessage";
import SendWhatsAppMedia from "../../../services/WbotServices/SendWhatsAppMedia";
import DeleteWhatsAppMessage from "../../../services/WbotServices/DeleteWhatsAppMessage";

// A normalizeJid de produção, tirada do próprio whaileys.ts (importar o módulo abriria banco
// e sessões): prova o endereço final entregue ao socket.
const fonte = fs.readFileSync(
  path.join(__dirname, "../../../providers/WhatsApp/Implementations/whaileys.ts"),
  "utf8"
);
const corpo = /const normalizeJid = \(jid: string\): string => \{([\s\S]*?)\r?\n\};/.exec(
  fonte
);
// eslint-disable-next-line no-new-func
const normalizeJid = new Function("jid", corpo![1]) as (j: string) => string;

const LID14 = "12345678901234";
const LID15 = "123456789012345";
const FONE = "554799990000";
const ticket = (contact: any, isGroup = false): any => ({
  whatsappId: 167,
  isGroup,
  contact,
  update: jest.fn()
});

describe("endereço de envio do contato", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSend.mockResolvedValue({ id: "ID" });
    mockMedia.mockResolvedValue({ id: "ID" });
  });

  it.each([
    ["só LID, 14 dígitos", { number: LID14, lid: `${LID14}@lid` }, `${LID14}@lid`],
    ["só LID, 15 dígitos", { number: LID15, lid: `${LID15}@lid` }, `${LID15}@lid`],
    ["LID sem sufixo", { number: LID15, lid: LID15 }, `${LID15}@lid`],
    ["LID com aparelho", { number: LID15, lid: `${LID15}:3@lid` }, `${LID15}@lid`],
    ["LID só em number", { number: LID15, lid: null }, `${LID15}@lid`],
    ["LID curto igual ao number", { number: "1234567890123", lid: "1234567890123@lid" }, "1234567890123@lid"],
    ["telefone sem LID", { number: FONE, lid: null }, `${FONE}@s.whatsapp.net`],
    ["telefone com LID", { number: FONE, lid: `${LID15}@lid` }, `${FONE}@s.whatsapp.net`],
    ["telefone com nono dígito", { number: "5547999990000", lid: "" }, "5547999990000@s.whatsapp.net"]
  ])("%s", async (_nome, contato, esperado) => {
    await SendWhatsAppMessage({ body: "x", ticket: ticket(contato) });
    expect(mockSend.mock.calls[0][0]).toBe(167);
    expect(normalizeJid(mockSend.mock.calls[0][1])).toBe(esperado);
  });

  // ShowTicketService carrega o contato sem a coluna lid.
  it("contato carregado sem lid ainda sai para @lid", () => {
    expect(jidDoContato({ number: LID14 })).toBe(`${LID14}@lid`);
  });

  it("grupo continua em @g.us", () => {
    expect(jidDoContato({ number: "120363000000000000" }, true)).toBe(
      "120363000000000000@g.us"
    );
  });

  it("mídia e exclusão usam o mesmo endereço", async () => {
    const unlink = jest.spyOn(fs, "unlinkSync").mockImplementation(() => undefined);
    const t = ticket({ number: LID15, lid: `${LID15}@lid` });
    await SendWhatsAppMedia({
      ticket: t,
      media: { filename: "a.pdf", mimetype: "application/pdf", path: "a" } as any
    });
    expect(mockMedia.mock.calls[0][1]).toBe(`${LID15}@lid`);
    unlink.mockRestore();

    mockFindMessage.mockResolvedValue({ id: "M", fromMe: true, ticket: t, update: jest.fn() });
    await DeleteWhatsAppMessage("M");
    expect(mockDelete.mock.calls[0][1]).toBe(`${LID15}@lid`);
  });
});

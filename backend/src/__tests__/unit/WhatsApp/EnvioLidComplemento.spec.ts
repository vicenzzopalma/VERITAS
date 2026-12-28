const mockCheck = jest.fn();
const mockFoto = jest.fn();
const mockFindOne = jest.fn();
const mockMsgFindAll = jest.fn();
const mockEmit = jest.fn();
const mockShow = jest.fn();
const mockUpdate = jest.fn();
jest.mock("../../../providers/WhatsApp", () => ({
  whatsappProvider: {
    checkNumber: (...a: any[]) => mockCheck(...a),
    getProfilePicUrl: (...a: any[]) => mockFoto(...a)
  }
}));
const mockEnviar = jest.fn();
jest.mock("../../../providers/WhatsApp/whatsappProvider", () => ({
  whatsappProvider: { sendMessage: (...a: any[]) => mockEnviar(...a) }
}));
jest.mock("../../../models/Contact", () => ({
  __esModule: true,
  default: { findOne: (...a: any[]) => mockFindOne(...a) }
}));
jest.mock("../../../models/Ticket", () => ({ __esModule: true, default: {} }));
jest.mock("../../../models/Message", () => ({
  __esModule: true,
  default: { findAll: (...a: any[]) => mockMsgFindAll(...a) }
}));
jest.mock("../../../helpers/GetDefaultWhatsApp", () => ({
  __esModule: true,
  default: async () => ({ id: 1 })
}));
jest.mock("../../../libs/socket", () => ({
  getIO: () => ({ to: () => ({ emit: mockEmit }), emit: mockEmit })
}));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
}));
const mockVazio = () => ({ __esModule: true, default: jest.fn() });
jest.mock("../../../services/MessageServices/CreateMessageService", () => ({
  __esModule: true,
  default: async () => ({ id: "M" })
}));
jest.mock("../../../services/MessageServices/SaveMessageInteractionService", () => mockVazio());
jest.mock("../../../services/ContactServices/CreateOrUpdateContactService", () => ({
  __esModule: true,
  default: async (d: any) => ({ id: 1, ...d })
}));
jest.mock("../../../services/TicketServices/FindOrCreateTicketService", () => ({
  __esModule: true,
  default: async () => ({ id: 3, update: jest.fn() })
}));
jest.mock("../../../services/TicketServices/UpdateTicketService", () => mockVazio());
jest.mock("../../../services/WhatsappService/ShowWhatsAppService", () => ({
  __esModule: true,
  default: async () => ({
    queues: [
      { id: 1, name: "A", greetingMessage: "ola" },
      { id: 2, name: "B", greetingMessage: "oi" }
    ],
    greetingMessage: "menu"
  })
}));
jest.mock("../../../services/ContactServices/ListContactsService", () => mockVazio());
jest.mock("../../../services/ContactServices/CreateContactService", () => mockVazio());
jest.mock("../../../services/ContactServices/DeleteContactService", () => mockVazio());
jest.mock("../../../services/ContactServices/GetContactService", () => mockVazio());
jest.mock("../../../services/ContactServices/ShowContactService", () => ({
  __esModule: true,
  default: (...a: any[]) => mockShow(...a)
}));
jest.mock("../../../services/ContactServices/UpdateContactService", () => ({
  __esModule: true,
  default: (...a: any[]) => mockUpdate(...a)
}));

import CheckContactNumber from "../../../services/WbotServices/CheckNumber";
import CheckIsValidContact from "../../../services/WbotServices/CheckIsValidContact";
import GetProfilePicUrl from "../../../services/WbotServices/GetProfilePicUrl";
import { update } from "../../../controllers/ContactController";
import {
  handleMessage,
  handleMessageSendError
} from "../../../handlers/handleWhatsappEvents";

const LID = "123456789012345";
const LID13 = "1234567890123";
const FONE = "554799990000";

beforeEach(() => jest.clearAllMocks());

describe("verificação de número e foto", () => {
  it("LID de contato nosso vale sem consultar o WhatsApp", async () => {
    mockFindOne.mockResolvedValue({ id: 1 });
    await CheckIsValidContact(LID);
    expect(await CheckContactNumber(LID)).toBe(LID);
    expect(mockCheck).not.toHaveBeenCalled();
  });

  it("LID desconhecido e telefone seguem para a consulta", async () => {
    mockFindOne.mockResolvedValue(null);
    mockCheck.mockResolvedValue("x");
    await CheckContactNumber(LID);
    mockFindOne.mockClear();
    await CheckContactNumber(FONE);
    expect(mockFindOne).not.toHaveBeenCalled();
    expect(mockCheck.mock.calls.map(c => c[1])).toEqual([LID, FONE]);
  });

  it("foto é pedida em @lid só para LID", async () => {
    await GetProfilePicUrl(LID);
    await GetProfilePicUrl(FONE);
    await GetProfilePicUrl(`${FONE}@s.whatsapp.net`);
    expect(mockFoto.mock.calls.map(c => c[1])).toEqual([
      `${LID}@lid`,
      FONE,
      `${FONE}@s.whatsapp.net`
    ]);
  });

  it.each([
    ["só LID, mesmo number", { number: LID13, lid: `${LID13}@lid` }, LID13, 0],
    ["só LID ganhando telefone", { number: LID13, lid: `${LID13}@lid` }, FONE, 1],
    ["telefone", { number: FONE, lid: `${LID}@lid` }, FONE, 1]
  ])("editar contato: %s", async (_n, atual, number, consultas) => {
    mockShow.mockResolvedValue(atual);
    mockCheck.mockResolvedValue("x");
    mockUpdate.mockResolvedValue({ id: 1 });
    const res: any = { status: () => ({ json: jest.fn() }) };
    await update({ params: { contactId: "1" }, body: { name: "N", number } } as any, res);
    expect(mockCheck).toHaveBeenCalledTimes(consultas);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("saudação de fila", () => {
  it.each([
    ["só LID", LID13, `${LID13}@lid`, `${LID13}@lid`],
    ["telefone", FONE, `${LID}@lid`, `${FONE}@c.us`]
  ])("%s", async (_n, number, lid, esperado) => {
    await handleMessage(
      { id: "M", body: "1", fromMe: false, hasMedia: false, type: "chat", timestamp: 1, from: "a", to: "b" } as any,
      { name: "x", number, lid, isGroup: false },
      { whatsappId: 9, unreadMessages: 1 }
    );
    expect(mockEnviar.mock.calls[0][1]).toBe(esperado);
  });
});

describe("recusa do WhatsApp depois do envio", () => {
  const msg = (d: any): any => {
    const m: any = { id: "M", ticketId: 3, fromMe: true, ack: 1, ...d };
    m.update = jest.fn(async (u: any) => Object.assign(m, u));
    return m;
  };

  it("espera o eco ser gravado, marca o código e avisa a tela", async () => {
    const m = msg({});
    mockMsgFindAll.mockResolvedValueOnce([]).mockResolvedValueOnce([m]);
    expect(await handleMessageSendError("M", "463", 9, [0, 0, 0])).toBe(true);
    expect(m.ack).toBe(-463);
    expect(mockEmit).toHaveBeenCalledWith("appMessage", { action: "update", message: m });
    expect(mockEnviar).not.toHaveBeenCalled();
  });

  it("não mexe em mensagem entregue nem quebra com id desconhecido", async () => {
    const m = msg({ ack: 3 });
    mockMsgFindAll.mockResolvedValueOnce([m]);
    expect(await handleMessageSendError("M", "400", 9, [0])).toBe(false);
    expect(m.ack).toBe(3);
    mockMsgFindAll.mockResolvedValue([]);
    expect(await handleMessageSendError("Z", undefined, 9, [0, 0])).toBe(false);
  });
});

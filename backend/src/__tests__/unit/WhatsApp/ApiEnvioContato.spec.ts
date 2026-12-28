// POST /api/messages/send: o contato criado ou atualizado recebe só os dígitos do telefone.
const mockCheck = jest.fn();
const mockContato = jest.fn();
const mockEnviar = jest.fn();
const vazio = () => ({ __esModule: true, default: jest.fn() });
jest.mock("../../../services/WbotServices/CheckIsValidContact", () => vazio());
jest.mock("../../../services/WbotServices/CheckNumber", () => ({
  __esModule: true,
  default: (...a: any[]) => mockCheck(...a)
}));
jest.mock("../../../services/WbotServices/GetProfilePicUrl", () => vazio());
jest.mock("../../../services/ContactServices/CreateOrUpdateContactService", () => ({
  __esModule: true,
  default: (...a: any[]) => mockContato(...a)
}));
jest.mock("../../../helpers/GetDefaultWhatsApp", () => ({
  __esModule: true,
  default: async () => ({ id: 1 })
}));
jest.mock("../../../models/Whatsapp", () => ({ __esModule: true, default: {} }));
jest.mock("../../../models/Message", () => ({ __esModule: true, default: {} }));
jest.mock("../../../services/TicketServices/FindOrCreateTicketService", () => ({
  __esModule: true,
  default: async () => ({ id: 5 })
}));
jest.mock("../../../services/TicketServices/ShowTicketService", () => ({
  __esModule: true,
  default: async () => ({ id: 5 })
}));
jest.mock("../../../helpers/SetTicketMessagesAsRead", () => vazio());
jest.mock("../../../services/WbotServices/SendWhatsAppMedia", () => vazio());
jest.mock("../../../services/WbotServices/SendWhatsAppMessage", () => ({
  __esModule: true,
  default: (...a: any[]) => mockEnviar(...a)
}));
jest.mock("../../../helpers/fileSignatureHelper", () => ({
  validateFileMagicNumber: jest.fn()
}));

import { index } from "../../../controllers/ApiController";

const FONE = "554799990000";

it.each([`${FONE}@s.whatsapp.net`, FONE])(
  "checkNumber devolvendo %s grava só dígitos em number e name",
  async devolvido => {
    jest.clearAllMocks();
    mockCheck.mockResolvedValue(devolvido);
    mockContato.mockResolvedValue({ id: 1 });
    const res: any = { send: jest.fn() };
    await index({ body: { number: FONE, body: "oi" } } as any, res);
    expect(mockContato.mock.calls[0][0]).toMatchObject({
      number: FONE,
      name: FONE,
      isGroup: false
    });
    expect(mockContato.mock.calls[0][0].lid).toBeUndefined();
    expect(mockEnviar).toHaveBeenCalledTimes(1);
  }
);

import { historyHelpers } from "../../../providers/WhatsApp/Implementations/whaileys";
import {
  resolveLidToPhoneNumber,
  saveLidMapping
} from "../../../services/WbotServices/LidResolutionService";

jest.mock("../../../services/WbotServices/LidResolutionService", () => ({
  saveLidMapping: jest.fn(async () => "novo"),
  resolveLidToPhoneNumber: jest.fn(async () => null),
  resolvePendingLidTickets: jest.fn()
}));
jest.mock("../../../models/Contact", () => ({
  __esModule: true,
  default: { findOne: jest.fn(async () => null) }
}));

// Números fictícios (DDD 00 não existe).
const LID = "100000000000001@lid";
const TEL = "5500900000001@s.whatsapp.net";
const EU_LID = "200000000000002@lid";
const EU_TEL = "5500900000002@s.whatsapp.net";

const contato = (key: any) =>
  historyHelpers.convertToContactPayload(
    key.remoteJid,
    { key: { id: "A", ...key }, message: { conversation: "oi" } } as any,
    { id: 5, profilePictureUrl: async () => undefined } as any
  );

describe("contato da mensagem", () => {
  it("mensagem nossa em conversa por LID: o contato é o destinatário, nunca a própria conta", async () => {
    const c = await contato({
      fromMe: true,
      remoteJid: LID,
      senderLid: EU_LID,
      senderPn: EU_TEL,
      recipientLid: LID,
      recipientPn: TEL
    });
    expect(c).toMatchObject({ number: "5500900000001", lid: LID });
    expect(saveLidMapping).toHaveBeenCalledWith(LID, TEL, 5);
  });

  it("mensagem nossa sem o telefone do destinatário fica só com o LID", async () => {
    const c = await contato({ fromMe: true, remoteJid: LID, senderPn: EU_TEL });
    expect(c).toMatchObject({ number: "100000000000001", lid: LID });
    expect(saveLidMapping).not.toHaveBeenCalled();
  });

  it("recebida com sender_pn usa o telefone; LID curto é procurado com o sufixo", async () => {
    expect(
      await contato({ remoteJid: LID, senderLid: LID, senderPn: TEL })
    ).toMatchObject({ number: "5500900000001", lid: LID });
    const curto = await contato({ remoteJid: "10000000001@lid" });
    expect(curto).toMatchObject({ lid: "10000000001@lid" });
    expect(resolveLidToPhoneNumber).toHaveBeenCalledWith(
      "10000000001@lid",
      expect.anything()
    );
  });
});

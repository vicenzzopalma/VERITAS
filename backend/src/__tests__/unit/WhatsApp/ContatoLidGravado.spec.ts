// Nenhum caminho de envio pode gravar em Contacts.lid algo que não seja um LID, e o eco da
// mensagem enviada precisa cair no contato que já existe.
const mockContactFindOne = jest.fn();
const mockContactCreate = jest.fn();
jest.mock("../../../models/Contact", () => ({
  __esModule: true,
  default: {
    findOne: (...a: any[]) => mockContactFindOne(...a),
    create: (...a: any[]) => mockContactCreate(...a)
  }
}));
jest.mock("../../../models/Ticket", () => ({
  __esModule: true,
  default: { update: jest.fn() }
}));
jest.mock("../../../models/Message", () => ({
  __esModule: true,
  default: { update: jest.fn() }
}));
const mockUpsert = jest.fn();
jest.mock("../../../models/LidMapping", () => ({
  __esModule: true,
  default: { upsert: (...a: any[]) => mockUpsert(...a), findByPk: jest.fn() }
}));
jest.mock("../../../providers/WhatsApp/Implementations/whaileys", () => ({
  getAllSessions: () => new Map()
}));
jest.mock("../../../libs/socket", () => ({ getIO: () => ({ emit: jest.fn() }) }));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() }
}));

import { Op } from "sequelize";
import CreateOrUpdateContactService from "../../../services/ContactServices/CreateOrUpdateContactService";

const FONE = "554799990000";
const LID = "123456789012345";
const LID13 = "1234567890123";

const contato = (dados: any): any => {
  const c: any = { profilePicUrl: "", isGroup: false, ...dados };
  c.update = jest.fn(async (u: any) => Object.assign(c, u));
  c.destroy = jest.fn();
  return c;
};

// Banco de um contato só: responde às buscas por number e por lid (LIKE 'x%').
const bancoCom = (c: any): void => {
  mockContactFindOne.mockImplementation(async ({ where }: any) => {
    if (where.number && typeof where.number === "string") {
      return where.number === c.number ? c : null;
    }
    const ou = where[Op.or] || [];
    const achou = ou.some(
      (o: any) =>
        o.number === c.number ||
        (o.lid && c.lid && c.lid.startsWith(String(o.lid[Op.like] || o.lid).replace("%", "")))
    );
    return achou ? c : null;
  });
};

describe("Contacts.lid só recebe LID", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockContactCreate.mockImplementation(async (d: any) => contato({ id: 99, ...d }));
  });

  it.each([
    ["LID verdadeiro já gravado", `${LID}@lid`],
    ["sem LID", null]
  ])("jid de telefone em number não troca o lid (%s)", async (_n, lid) => {
    const c = contato({ id: 1, name: "Fulano", number: FONE, lid });
    bancoCom(c);
    const r = await CreateOrUpdateContactService({
      name: FONE,
      number: `${FONE}@s.whatsapp.net`,
      isGroup: false
    });
    expect(r.id).toBe(1);
    expect(c.lid).toBe(lid);
    expect(c.name).toBe("Fulano");
    expect(c.number).toBe(FONE);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("jid de telefone no campo lid é ignorado, no contato novo e no antigo", async () => {
    mockContactFindOne.mockResolvedValue(null);
    await CreateOrUpdateContactService({
      name: "x",
      number: FONE,
      lid: `${FONE}@s.whatsapp.net@lid`,
      isGroup: false
    });
    expect(mockContactCreate.mock.calls[0][0].lid).toBeUndefined();

    const c = contato({ id: 1, name: "Fulano", number: FONE, lid: `${LID}@lid` });
    bancoCom(c);
    await CreateOrUpdateContactService({
      name: "x",
      number: FONE,
      lid: `${FONE}@s.whatsapp.net`,
      isGroup: false
    });
    expect(c.lid).toBe(`${LID}@lid`);
  });

  it("LID de verdade continua sendo gravado e conserta um lid estragado", async () => {
    const c = contato({
      id: 1,
      name: "Fulano",
      number: FONE,
      lid: `${FONE}@s.whatsapp.net@lid`
    });
    bancoCom(c);
    await CreateOrUpdateContactService({
      name: "Fulano",
      number: FONE,
      lid: `${LID}:7@lid`,
      isGroup: false
    });
    expect(c.lid).toBe(`${LID}@lid`);
  });
});

describe("eco do envio para @lid", () => {
  beforeEach(() => jest.clearAllMocks());

  // convertToContactPayload entrega number = dígitos do LID e lid = remoteJid.
  it.each([
    ["15 dígitos", "223456789012345"],
    ["13 dígitos, tamanho de telefone", LID13]
  ])("cai no contato que já existe (%s)", async (_n, lid) => {
    const c = contato({ id: 7, name: "Fulano", number: lid, lid: `${lid}@lid` });
    bancoCom(c);
    const r = await CreateOrUpdateContactService({
      name: lid,
      number: lid,
      lid: `${lid}@lid`,
      isGroup: false
    });
    expect(r.id).toBe(7);
    expect(mockContactCreate).not.toHaveBeenCalled();
    expect(c.number).toBe(lid);
    expect(c.lid).toBe(`${lid}@lid`);
    expect(c.name).toBe("Fulano");
  });
});

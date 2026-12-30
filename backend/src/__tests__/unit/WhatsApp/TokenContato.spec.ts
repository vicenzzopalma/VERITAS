const mockFindAll = jest.fn();
const mockResolver = jest.fn();
jest.mock("../../../models/LidMapping", () => ({
  __esModule: true,
  default: { findAll: (...a: any[]) => mockFindAll(...a) }
}));
jest.mock("../../../services/WbotServices/LidAprendizadoService", () => ({
  historicoConfiavel: () => process.env.VERITAS_LID_HISTORICO === "1"
}));
jest.mock("../../../services/WbotServices/LidResolutionService", () => ({
  resolveLidToPhoneNumber: (...a: any[]) => mockResolver(...a)
}));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }
}));

/* eslint-disable import/first */
import {
  comTokenNasDuasFormas,
  guardarTokensDoHistorico,
  tokenVencido
} from "../../../services/WbotServices/TokenContatoService";

// Números fictícios (DDD 00).
const LID = "10000000000001@lid";
const FONE = "5500900000001@s.whatsapp.net";
const TIPO = "contacts-tc-token";
const agora = String(Math.floor(Date.now() / 1000));
const antigo = String(Math.floor(Date.now() / 1000) - 40 * 24 * 60 * 60);

const cofre = (inicial: Record<string, any> = {}) => {
  const dados: Record<string, any> = { ...inicial };
  return {
    dados,
    get: jest.fn(async (_tipo: string, ids: string[]) =>
      ids.reduce(
        (r, id) => (dados[id] ? { ...r, [id]: dados[id] } : r),
        {} as Record<string, any>
      )
    ),
    set: jest.fn(async (d: any) => {
      Object.assign(dados, d[TIPO]);
    })
  };
};
const token = (texto: string, timestamp = agora) => ({
  token: Buffer.from(texto),
  timestamp
});

afterEach(() => {
  delete process.env.VERITAS_LID_APRENDER;
  delete process.env.VERITAS_LID_HISTORICO;
});

describe("token do contato pelas duas formas", () => {
  beforeEach(() => {
    mockFindAll.mockReset().mockResolvedValue([{ lid: "10000000000001" }]);
    mockResolver.mockReset().mockResolvedValue("5500900000001");
  });

  it("envio pelo telefone acha o token gravado pelo LID", async () => {
    const chaves = comTokenNasDuasFormas(cofre({ [LID]: token("a") }));
    const r = await chaves.get(TIPO, [FONE]);
    expect(r[FONE].token.toString()).toBe("a");
  });

  it("envio pelo LID acha o token gravado pelo telefone", async () => {
    const chaves = comTokenNasDuasFormas(cofre({ [FONE]: token("b") }));
    const r = await chaves.get(TIPO, [LID]);
    expect(r[LID].token.toString()).toBe("b");
  });

  it("com o token na forma pedida não consulta mais nada", async () => {
    const c = cofre({ [LID]: token("a"), [FONE]: token("b") });
    const r = await comTokenNasDuasFormas(c).get(TIPO, [FONE]);
    expect(r[FONE].token.toString()).toBe("b");
    expect(c.get).toHaveBeenCalledTimes(1);
    expect(mockFindAll).not.toHaveBeenCalled();
  });

  it("telefone com dois LIDs, token vencido ou par desconhecido: segue sem token", async () => {
    mockFindAll.mockResolvedValueOnce([{ lid: "1" }, { lid: "2" }]);
    expect(
      await comTokenNasDuasFormas(cofre({ [LID]: token("a") })).get(TIPO, [FONE])
    ).toEqual({});
    expect(
      await comTokenNasDuasFormas(cofre({ [LID]: token("a", antigo) })).get(TIPO, [FONE])
    ).toEqual({});
    mockResolver.mockResolvedValueOnce(null);
    expect(
      await comTokenNasDuasFormas(cofre({ [FONE]: token("b") })).get(TIPO, [LID])
    ).toEqual({});
  });

  it("falha do banco não impede o envio", async () => {
    mockFindAll.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    await expect(
      comTokenNasDuasFormas(cofre()).get(TIPO, [FONE])
    ).resolves.toEqual({});
  });

  it("outros tipos de chave e grupo passam direto", async () => {
    const chaves = comTokenNasDuasFormas(cofre());
    await chaves.get("session", [FONE]);
    await chaves.get(TIPO, ["1-2@g.us"]);
    expect(mockFindAll).not.toHaveBeenCalled();
    expect(mockResolver).not.toHaveBeenCalled();
  });

  it("VERITAS_LID_APRENDER=0 desliga a busca", async () => {
    process.env.VERITAS_LID_APRENDER = "0";
    const c = cofre({ [LID]: token("a") });
    expect(await comTokenNasDuasFormas(c).get(TIPO, [FONE])).toEqual({});
  });
});

describe("tokens que vêm no histórico", () => {
  it("por padrão não guarda: o remetente do histórico não é conferido", async () => {
    const c = cofre();
    expect(
      await guardarTokensDoHistorico(c, [
        { id: FONE, tcToken: Buffer.from("h"), tcTokenTimestamp: agora }
      ])
    ).toBe(0);
    expect(c.set).not.toHaveBeenCalled();
  });

  it("guarda os válidos e não troca um mais novo", async () => {
    process.env.VERITAS_LID_HISTORICO = "1";
    const outro = "10000000000002@lid";
    const c = cofre({ [LID]: token("notificacao") });
    const gravados = await guardarTokensDoHistorico(c, [
      { id: LID, tcToken: Buffer.from("velho"), tcTokenTimestamp: Number(agora) - 60 },
      { id: outro, tcToken: new Uint8Array([1, 2]), tcTokenTimestamp: agora },
      { id: "10000000000003@lid", tcToken: Buffer.from("x"), tcTokenTimestamp: antigo },
      { id: "1-2@g.us", tcToken: Buffer.from("g"), tcTokenTimestamp: agora },
      { id: "10000000000004@lid" }
    ]);
    expect(gravados).toBe(1);
    expect(c.dados[LID].token.toString()).toBe("notificacao");
    // A whaileys só anexa e a chave só é gravada direito como Buffer.
    expect(Buffer.isBuffer(c.dados[outro].token)).toBe(true);
    expect(Object.keys(c.dados)).toHaveLength(2);
  });

  it("vence depois de quatro blocos de sete dias", () => {
    expect(tokenVencido(agora)).toBe(false);
    expect(tokenVencido(antigo)).toBe(true);
    expect(tokenVencido(undefined)).toBe(true);
  });
});

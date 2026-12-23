import { Request, Response } from "express";

import isAuthApi from "../../../middleware/isAuthApi";
import Setting from "../../../models/Setting";

jest.mock("../../../models/Setting", () => ({
  __esModule: true,
  default: { findOne: jest.fn() }
}));

const TOKEN = "11111111-2222-4333-8444-555555555555";
const OUTRO_LONGO = "valor-longo-de-outra-configuracao-0123456789";

type Linha = { key: string; value: string | null };

// Tabela em memória: respeita o "where" recebido, por chave ou por valor,
// para que uma volta da busca por valor quebre estes testes.
const usarSettings = (linhas: Linha[]) => {
  (Setting.findOne as jest.Mock).mockImplementation(
    async ({ where }: { where: Partial<Linha> }) =>
      linhas.find(l =>
        (Object.keys(where) as (keyof Linha)[]).every(c => l[c] === where[c])
      ) || null
  );
};

const PADRAO: Linha[] = [
  { key: "userCreation", value: "enabled" },
  { key: "call", value: "disabled" },
  { key: "outraIntegracao", value: OUTRO_LONGO },
  { key: "userApiToken", value: TOKEN }
];

const chamar = async (authorization?: string) => {
  const next = jest.fn();
  let status: number | undefined;
  try {
    await isAuthApi({ headers: { authorization } } as Request, {} as Response, next);
  } catch (err: any) {
    status = err.statusCode;
  }
  return { passou: next.mock.calls.length === 1, status };
};

describe("isAuthApi (POST /api/messages/send)", () => {
  beforeEach(() => usarSettings(PADRAO));

  it("aceita o token gravado em userApiToken", async () => {
    expect(await chamar(`Bearer ${TOKEN}`)).toEqual({ passou: true });
  });

  it.each(["enabled", "disabled", OUTRO_LONGO])(
    "recusa o valor de outra Setting (%s)",
    async valor => {
      expect(await chamar(`Bearer ${valor}`)).toEqual({
        passou: false,
        status: 403
      });
    }
  );

  it.each([undefined, ""])("recusa sem cabeçalho (%p)", async header => {
    expect(await chamar(header)).toEqual({ passou: false, status: 401 });
  });

  it.each(["Bearer", "Bearer ", `Bearer ${TOKEN.slice(0, -1)}`, `Bearer ${TOKEN}x`])(
    "recusa token vazio ou parcial (%p)",
    async header => {
      expect(await chamar(header)).toEqual({ passou: false, status: 403 });
    }
  );

  it.each(["", null, "enabled", "token-curto"])(
    "recusa quando a própria chave tem valor vazio ou curto (%p)",
    async valor => {
      usarSettings([{ key: "userApiToken", value: valor }]);
      expect(await chamar(`Bearer ${valor || ""}`)).toEqual({
        passou: false,
        status: 403
      });
    }
  );

  it("recusa quando a chave da API não existe", async () => {
    usarSettings(PADRAO.filter(l => l.key !== "userApiToken"));
    expect(await chamar(`Bearer ${TOKEN}`)).toEqual({
      passou: false,
      status: 403
    });
  });
});

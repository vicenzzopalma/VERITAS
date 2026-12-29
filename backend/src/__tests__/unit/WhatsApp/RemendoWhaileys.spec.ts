/* eslint-disable @typescript-eslint/no-var-requires, global-require */
// Falha se o remendo de segurança não estiver na whaileys instalada. Para aplicar:
// npm run postinstall (ou node scripts/remendo-whaileys.js) dentro de backend.
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const backend = path.resolve(__dirname, "../../../..");
const remendo = require("../../../../scripts/remendo-whaileys");
const { arquivos } = require("../../../../scripts/remendo-whaileys/trocas");
const pacote = JSON.parse(fs.readFileSync(path.join(backend, "package.json"), "utf8"));

const TRAVA = "lib/Utils/trava-veritas.js";

describe("remendo na whaileys instalada", () => {
  it("está aplicado em todos os arquivos", () => {
    const faltando = remendo.conferir().filter((e: any) => e.estado !== "remendado");
    expect(faltando).toEqual([]);
  });

  it("a versão é exata e o npm install aplica o remendo", () => {
    expect(pacote.dependencies.whaileys).toBe("6.5.1");
    expect(pacote.scripts.postinstall).toBe("node scripts/remendo-whaileys.js");
  });

  it("o início do backend aplica o remendo antes de carregar qualquer outra coisa", () => {
    const app = fs.readFileSync(path.join(backend, "src/app.ts"), "utf8");
    expect(app.trimStart().startsWith('import "./bootstrap";')).toBe(true);
    const inicio = fs.readFileSync(path.join(backend, "src/bootstrap.ts"), "utf8");
    expect(inicio).toContain('require("../scripts/remendo-whaileys").aplicar()');
  });
});

describe("aplicação do remendo", () => {
  let pasta: string;
  const ler = (a: string): string => fs.readFileSync(path.join(pasta, a), "utf8");

  // pacote de mentira só com os arquivos que o remendo toca, no estado original
  beforeEach(() => {
    pasta = fs.mkdtempSync(path.join(os.tmpdir(), "remendo-"));
    const instalada = remendo.pastaPadrao();
    fs.copyFileSync(path.join(instalada, "package.json"), path.join(pasta, "package.json"));
    arquivos.forEach(({ arquivo }: any) => {
      const copia = path.join(instalada, `${arquivo}.original-veritas`);
      fs.mkdirSync(path.dirname(path.join(pasta, arquivo)), { recursive: true });
      fs.copyFileSync(
        fs.existsSync(copia) ? copia : path.join(instalada, arquivo),
        path.join(pasta, arquivo)
      );
    });
  });
  afterEach(() => fs.rmSync(pasta, { recursive: true, force: true }));

  it("aplica uma vez, não repete e volta ao original", () => {
    const original = ler("lib/Socket/chats.js");
    expect(remendo.aplicado(pasta)).toBe(false);
    expect(remendo.aplicar(pasta)).toBe(true);
    expect(remendo.aplicado(pasta)).toBe(true);
    expect(ler("lib/Socket/chats.js")).toContain("deveRecusar");
    expect(remendo.aplicar(pasta)).toBe(false);
    remendo.desfazer(pasta);
    expect(ler("lib/Socket/chats.js")).toBe(original);
    expect(fs.existsSync(path.join(pasta, TRAVA))).toBe(false);
  });

  it("completa um remendo que ficou pela metade", () => {
    remendo.aplicar(pasta);
    fs.copyFileSync(
      path.join(pasta, "lib/Utils/history.js.original-veritas"),
      path.join(pasta, "lib/Utils/history.js")
    );
    fs.unlinkSync(path.join(pasta, TRAVA));
    expect(remendo.aplicado(pasta)).toBe(false);
    expect(remendo.aplicar(pasta)).toBe(true);
    expect(remendo.aplicado(pasta)).toBe(true);
  });

  it("não mexe em nada se um arquivo for desconhecido", () => {
    fs.appendFileSync(path.join(pasta, "lib/Utils/history.js"), "\n// mudou");
    const antes = ler("lib/Socket/chats.js");
    expect(() => remendo.aplicar(pasta)).toThrow("lib/Utils/history.js");
    expect(ler("lib/Socket/chats.js")).toBe(antes);
    expect(fs.existsSync(path.join(pasta, TRAVA))).toBe(false);
  });

  it("recusa outra versão da biblioteca", () => {
    fs.writeFileSync(path.join(pasta, "package.json"), '{"version":"6.5.2"}');
    expect(() => remendo.aplicar(pasta)).toThrow("6.5.2");
  });

  it("a linha de comando sai com erro quando a opção é inválida", () => {
    const r = spawnSync(process.execPath, ["scripts/remendo-whaileys.js", "--xyz"], { cwd: backend });
    expect(r.status).toBe(1);
  });
});

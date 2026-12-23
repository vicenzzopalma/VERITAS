// O proxy público (frontend/server.js) não pode alcançar /internal/painel.
import { ChildProcess, spawn } from "child_process";
import net from "net";
import path from "path";

const SERVER = path.resolve(__dirname, "../../../../../frontend/server.js");
let porta: number;
let filho: ChildProcess;

// Pedido cru: clientes HTTP normalizam o caminho e esconderiam os desvios.
const pedir = (alvo: string): Promise<string> =>
  new Promise((resolve, reject) => {
    let resposta = "";
    const s: net.Socket = net.connect(porta, "127.0.0.1", () =>
      s.write(
        `GET ${alvo} HTTP/1.1\r\nHost: x\r\nAccept: application/json\r\nConnection: close\r\n\r\n`
      )
    );
    s.on("data", (d: Buffer) => {
      resposta += d;
    });
    s.on("end", () => resolve(resposta));
    s.on("error", reject);
  });

beforeAll(async () => {
  porta = await new Promise<number>(resolve => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  filho = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(porta) },
    stdio: ["ignore", "pipe", "inherit"]
  });
  await new Promise(resolve => filho.stdout!.once("data", resolve));
});

afterAll(() => {
  filho.kill();
});

it.each([
  "/internal/painel/estado",
  "/internal/painel",
  "/INTERNAL/Painel/estado?x=1",
  "/internal\\painel/estado#",
  "http://x/internal/painel/estado",
  "/%69nternal/painel/estado",
  "//internal//painel/estado"
])("recusa %s", async alvo => {
  const r = await pedir(alvo);
  expect(r).toMatch(/^HTTP\/1\.1 404 /);
  expect(r).toContain("Não encontrado");
});

it("não mexe nos outros caminhos", async () => {
  expect(await pedir("/internal/outra/rota")).not.toContain("Não encontrado");
});

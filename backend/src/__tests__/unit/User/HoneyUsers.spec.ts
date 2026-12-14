import fs from "fs";
import os from "os";
import path from "path";
import {
  isHoneyUser,
  reportHoneyLogin,
  resetHoneyUsersCache
} from "../../../helpers/honeyUsers";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "honey-"));
const listFile = path.join(tmp, "honey-users.txt");
const logFile = path.join(tmp, "hook.log");

const waitFor = async (fn: () => boolean): Promise<void> => {
  for (let i = 0; i < 50; i += 1) {
    if (fn()) return;
    // eslint-disable-next-line no-await-in-loop
    await new Promise(r => setTimeout(r, 20));
  }
};

describe("usuários-isca do login", () => {
  beforeEach(() => {
    delete process.env.HONEY_USERS;
    process.env.HONEY_USERS_FILE = listFile;
    process.env.HONEY_LOG = logFile;
    if (fs.existsSync(logFile)) fs.unlinkSync(logFile);
    fs.writeFileSync(listFile, "# comentario\nIsca@Exemplo.com\n\n");
    resetHoneyUsersCache();
  });

  it("sem lista nenhum e-mail é isca", () => {
    fs.unlinkSync(listFile);
    resetHoneyUsersCache();
    expect(isHoneyUser("isca@exemplo.com")).toBe(false);
  });

  it("reconhece e-mail do arquivo, sem diferenciar maiúsculas", () => {
    expect(isHoneyUser(" ISCA@exemplo.com ")).toBe(true);
    expect(isHoneyUser("real@exemplo.com")).toBe(false);
    expect(isHoneyUser(undefined)).toBe(false);
    expect(isHoneyUser({})).toBe(false);
  });

  it("aceita a variável HONEY_USERS", () => {
    process.env.HONEY_USERS = "a@x.com, b@y.com";
    resetHoneyUsersCache();
    expect(isHoneyUser("b@y.com")).toBe(true);
  });

  it("registra a tentativa sem gravar a senha", async () => {
    reportHoneyLogin(
      {
        ip: "::ffff:1.2.3.4",
        headers: { "x-real-ip": "9.9.9.9", "user-agent": "ua" }
      },
      "Isca@Exemplo.com",
      "segredo123"
    );
    await waitFor(
      () =>
        fs.existsSync(logFile) &&
        fs.readFileSync(logFile, "utf8").endsWith("\n")
    );
    const ev = JSON.parse(fs.readFileSync(logFile, "utf8").trim());
    expect(ev.email).toBe("isca@exemplo.com");
    expect(ev.x_real_ip).toBe("9.9.9.9");
    expect(ev.pwd_len).toBe(10);
    expect(ev.pwd_sha256_8).toHaveLength(8);
    expect(JSON.stringify(ev)).not.toContain("segredo123");
  });

  it("nunca lança erro, mesmo com log impossível", () => {
    process.env.HONEY_LOG = path.join(tmp, "nao", "existe", "x.log");
    expect(() =>
      reportHoneyLogin({}, "isca@exemplo.com", 5 as unknown)
    ).not.toThrow();
  });
});

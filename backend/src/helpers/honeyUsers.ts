// Usuários-isca (honeytokens) do login.
//
// A lista NUNCA fica no repositório nem no .env: vem da variável HONEY_USERS
// (e-mails separados por vírgula) ou do arquivo HONEY_USERS_FILE
// (padrão /etc/soc/honey-users.txt, um e-mail por linha, só root lê).
// Nenhum usuário-isca existe no banco: o login segue o fluxo normal e devolve
// o mesmo erro genérico de sempre. Este helper só registra a tentativa numa
// linha JSON, que o coletor de segurança da VPS lê e transforma em alerta.
import fs from "fs";
import crypto from "crypto";

const DEFAULT_FILE = "/etc/soc/honey-users.txt";
const DEFAULT_LOG = "/var/log/honeytokens/veritas-hook.log";
const RELOAD_MS = 60 * 1000;

let cache: { at: number; list: Set<string> } = { at: 0, list: new Set() };

const norm = (s: unknown): string =>
  typeof s === "string" ? s.trim().toLowerCase() : "";

const loadList = (): Set<string> => {
  const now = Date.now();
  if (now - cache.at < RELOAD_MS) return cache.list;
  const items: string[] = [];
  (process.env.HONEY_USERS || "").split(",").forEach(e => items.push(e));
  try {
    const file = process.env.HONEY_USERS_FILE || DEFAULT_FILE;
    if (fs.existsSync(file)) {
      fs.readFileSync(file, "utf8")
        .split(/\r?\n/)
        .forEach(e => items.push(e));
    }
  } catch (_) {
    // sem lista: nenhum e-mail é isca
  }
  cache = {
    at: now,
    list: new Set(items.map(norm).filter(e => e && !e.startsWith("#")))
  };
  return cache.list;
};

export const resetHoneyUsersCache = (): void => {
  cache = { at: 0, list: new Set() };
};

export const isHoneyUser = (email: unknown): boolean => {
  const e = norm(email);
  return !!e && loadList().has(e);
};

interface HoneyReq {
  ip?: string;
  headers?: Record<string, unknown>;
}

const header = (req: HoneyReq, name: string): string => {
  const v = req.headers ? req.headers[name] : undefined;
  if (Array.isArray(v)) return String(v[0] || "").slice(0, 300);
  return typeof v === "string" ? v.slice(0, 300) : "";
};

// Registra sem bloquear e sem nunca lançar erro: o login não pode mudar.
export const reportHoneyLogin = (
  req: HoneyReq,
  email: unknown,
  password: unknown
): void => {
  try {
    const pwd = typeof password === "string" ? password : "";
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      source: "veritas-login",
      email: norm(email).slice(0, 200),
      pwd_len: pwd.length,
      pwd_sha256_8: pwd
        ? crypto.createHash("sha256").update(pwd).digest("hex").slice(0, 8)
        : "",
      ip: req.ip || "",
      x_real_ip: header(req, "x-real-ip"),
      x_forwarded_for: header(req, "x-forwarded-for"),
      user_agent: header(req, "user-agent")
    });
    const file = process.env.HONEY_LOG || DEFAULT_LOG;
    fs.appendFile(file, `${line}\n`, () => undefined);
  } catch (_) {
    // nunca interfere no login
  }
};

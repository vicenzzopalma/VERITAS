import crypto from "crypto";

// Regras puras do link externo de conversa (testáveis sem banco).

export const TOKEN_BYTES = 32;

/** Token aleatório forte, base64url (43 caracteres para 32 bytes). */
export const generateToken = (): string =>
  crypto.randomBytes(TOKEN_BYTES).toString("base64url");

export const hashToken = (token: string): string =>
  crypto.createHash("sha256").update(String(token), "utf8").digest("hex");

/** Formato aceito antes de ir ao banco: base64url com 43 caracteres. */
export const isWellFormedToken = (token: unknown): token is string =>
  typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

export type Validity = "24h" | "7d" | "30d" | "never";

const VALIDITY_MS: Record<Exclude<Validity, "never">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000
};

export const isValidity = (v: unknown): v is Validity =>
  v === "24h" || v === "7d" || v === "30d" || v === "never";

export const expiresAtFor = (validity: Validity, now = new Date()): Date | null =>
  validity === "never" ? null : new Date(now.getTime() + VALIDITY_MS[validity]);

export type LinkState = "active" | "expired" | "revoked";

export const linkState = (
  link: { expiresAt?: Date | string | null; revokedAt?: Date | string | null },
  now = new Date()
): LinkState => {
  if (link.revokedAt) return "revoked";
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
};

/** Id de mensagem aceito na URL de mídia (a consulta é parametrizada). */
export const isWellFormedMessageId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 256;

/**
 * Número do próprio chip a partir de Whatsapps.session (creds.me.id, ex.:
 * "5547999998914:22@s.whatsapp.net"). Sem sessão ou formato inesperado: "".
 */
export const connectionNumberFromSession = (session?: string | null): string => {
  if (!session) return "";
  try {
    const data = JSON.parse(session);
    const me = (data && (data.creds?.me || data.me)) || {};
    const m = /^(\d{8,15})[:@]/.exec(String(me.id || ""));
    return m ? m[1] : "";
  } catch {
    return "";
  }
};

export type MediaKind = "image" | "audio" | "video" | "document" | null;

export const mediaKindOf = (
  mediaType?: string | null,
  rawMediaUrl?: string | null
): MediaKind => {
  if (!rawMediaUrl) return null;
  const t = String(mediaType || "").toLowerCase();
  const u = String(rawMediaUrl).toLowerCase().split("?")[0];
  if (t === "image" || t === "sticker" || /\.(jpe?g|png|webp|gif)$/.test(u)) return "image";
  if (t === "audio" || t === "ptt" || t === "voice" || /\.(ogg|oga|opus|mp3|m4a|aac|wav)$/.test(u)) {
    return "audio";
  }
  if (t === "video" || /\.(mp4|3gp|mov|webm)$/.test(u)) return "video";
  return "document";
};

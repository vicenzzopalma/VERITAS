import {
  isAnyAdmin,
  WhatsappAccessUser
} from "../WhatsappService/WhatsappAccessPolicy";

// Regras puras do envio pela Auditoria (sem banco nem socket), testáveis isoladamente.

export type ArchivedState = "arquivada" | "livre" | "desconhecido";

export type AuditSendErrorCode =
  | "ERR_AUDIT_SEND_FORBIDDEN"
  | "ERR_AUDIT_EMPTY_BODY"
  | "ERR_AUDIT_BODY_TOO_LONG"
  | "ERR_AUDIT_WHATSAPP_DISCONNECTED"
  | "ERR_AUDIT_ARCHIVED_CONFIRM"
  | "ERR_AUDIT_RATE_LIMIT"
  | "ERR_AUDIT_GROUP_NOT_ALLOWED";

export const AUDIT_SEND_MAX_BODY = 4096;

// Padrão: só perfil admin (admin_master e admin_operational/admin).
export const canSendFromAudit = (user?: WhatsappAccessUser): boolean =>
  isAnyAdmin(user);

export const isConnectedStatus = (status?: string | null): boolean =>
  String(status || "").toUpperCase() === "CONNECTED";

export const disconnectedReason = (status?: string | null): string => {
  const s = String(status || "").toUpperCase();
  if (s === "ARCHIVED") return "Conexão arquivada (aparelho fora de uso).";
  if (s === "QRCODE") return "Conexão aguardando leitura do QR Code.";
  if (s === "OPENING" || s === "PAIRING") return "Conexão ainda abrindo.";
  if (s === "TIMEOUT") return "Conexão sem resposta (timeout).";
  if (!s) return "Conexão sem status.";
  return "Conexão desconectada.";
};

export const combineArchivedState = (
  fromStore: boolean | undefined,
  fromArquivo: "arquivada" | "livre" | "sem_fonte"
): ArchivedState => {
  if (fromStore === true || fromArquivo === "arquivada") return "arquivada";
  if (fromStore === false || fromArquivo === "livre") return "livre";
  return "desconhecido";
};

export interface EvaluateInput {
  user?: WhatsappAccessUser;
  whatsappStatus?: string | null;
  sessionActive: boolean;
  isGroup: boolean;
  archivedState: ArchivedState;
  confirmArchived: boolean;
  body: string;
}

export type EvaluateResult =
  | { ok: true }
  | { ok: false; code: AuditSendErrorCode; status: number };

// Ordem: permissão, conteúdo, conexão, arquivada. O limite por destino fica no limitador.
export const evaluateAuditSend = (input: EvaluateInput): EvaluateResult => {
  if (!canSendFromAudit(input.user)) {
    return { ok: false, code: "ERR_AUDIT_SEND_FORBIDDEN", status: 403 };
  }
  const body = String(input.body || "");
  if (!body.trim()) {
    return { ok: false, code: "ERR_AUDIT_EMPTY_BODY", status: 400 };
  }
  if (body.length > AUDIT_SEND_MAX_BODY) {
    return { ok: false, code: "ERR_AUDIT_BODY_TOO_LONG", status: 400 };
  }
  if (input.isGroup) {
    return { ok: false, code: "ERR_AUDIT_GROUP_NOT_ALLOWED", status: 400 };
  }
  if (!isConnectedStatus(input.whatsappStatus) || !input.sessionActive) {
    return { ok: false, code: "ERR_AUDIT_WHATSAPP_DISCONNECTED", status: 409 };
  }
  // Regra do dono: nunca tocar em arquivada sem querer. Sem confirmação de que a
  // conversa está livre (arquivada OU desconhecido), o envio exige confirmação explícita.
  if (input.archivedState !== "livre" && input.confirmArchived !== true) {
    return { ok: false, code: "ERR_AUDIT_ARCHIVED_CONFIRM", status: 409 };
  }
  return { ok: true };
};

const envInt = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

// Limite por destino (conexão + contato), em memória: intervalo mínimo entre envios
// e teto por janela. Valores por env: AUDIT_SEND_MIN_INTERVAL_MS (3000),
// AUDIT_SEND_MAX_PER_WINDOW (10) e AUDIT_SEND_WINDOW_MS (600000).
export class DestinationLimiter {
  private hits = new Map<string, number[]>();

  private cfg() {
    return {
      minInterval: envInt("AUDIT_SEND_MIN_INTERVAL_MS", 3000),
      maxPerWindow: envInt("AUDIT_SEND_MAX_PER_WINDOW", 10),
      windowMs: envInt("AUDIT_SEND_WINDOW_MS", 600000)
    };
  }

  check(key: string, now: number = Date.now()): { ok: boolean; retryAfterMs: number } {
    const { minInterval, maxPerWindow, windowMs } = this.cfg();
    const recent = (this.hits.get(key) || []).filter(t => now - t < windowMs);
    this.hits.set(key, recent);
    const last = recent[recent.length - 1];
    if (last !== undefined && now - last < minInterval) {
      return { ok: false, retryAfterMs: minInterval - (now - last) };
    }
    if (maxPerWindow > 0 && recent.length >= maxPerWindow) {
      return { ok: false, retryAfterMs: windowMs - (now - recent[0]) };
    }
    return { ok: true, retryAfterMs: 0 };
  }

  record(key: string, now: number = Date.now()): void {
    const list = this.hits.get(key) || [];
    list.push(now);
    this.hits.set(key, list);
  }

  reset(): void {
    this.hits.clear();
  }
}

export const auditDestinationLimiter = new DestinationLimiter();

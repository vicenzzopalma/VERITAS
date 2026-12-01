import AppError from "../../../errors/AppError";

const mockTicketFind = jest.fn();
const mockUserFind = jest.fn();
const mockLogCreate = jest.fn();
const mockSend = jest.fn();
const mockStoreArchived = jest.fn();
const mockActive = jest.fn();
const mockSituacao = jest.fn();

jest.mock("../../../models/Ticket", () => ({
  __esModule: true,
  default: { findByPk: (...a: any[]) => mockTicketFind(...a) }
}));
jest.mock("../../../models/User", () => ({
  __esModule: true,
  default: { findByPk: (...a: any[]) => mockUserFind(...a) }
}));
jest.mock("../../../models/Contact", () => ({ __esModule: true, default: {} }));
jest.mock("../../../models/Whatsapp", () => ({ __esModule: true, default: {} }));
jest.mock("../../../models/AuditSendLog", () => ({
  __esModule: true,
  default: {
    sync: jest.fn().mockResolvedValue(undefined),
    create: (...a: any[]) => mockLogCreate(...a),
    findAll: jest.fn().mockResolvedValue([])
  }
}));
jest.mock("../../../services/WbotServices/SendWhatsAppMessage", () => ({
  __esModule: true,
  default: (...a: any[]) => mockSend(...a)
}));
jest.mock("../../../providers/WhatsApp/Implementations/whaileys", () => ({
  getStoreChatArchived: (...a: any[]) => mockStoreArchived(...a),
  hasActiveSession: (...a: any[]) => mockActive(...a)
}));
jest.mock("../../../helpers/retornoIaArquivo", () => ({
  situacaoArquivo: (...a: any[]) => mockSituacao(...a)
}));
jest.mock("../../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }
}));

// eslint-disable-next-line import/first
import {
  auditDestinationLimiter,
  combineArchivedState,
  DestinationLimiter,
  evaluateAuditSend
} from "../../../services/AuditServices/AuditSendPolicy";
// eslint-disable-next-line import/first
import {
  getAuditSendStatus,
  sendAuditMessage
} from "../../../services/AuditServices/SendAuditMessageService";

const ADMIN = { id: 1, email: "op@x.com", profile: "admin_operational" };
const MASTER = { id: 2, email: "m@x.com", profile: "admin_master" };
const CONTROL_HIGH = {
  id: 3,
  email: "c@x.com",
  profile: "whatsapp_control_high",
  canAccessConnections: true,
  connectionSectors: ["Junior"]
};
const OPERATOR = { id: 4, email: "o@x.com", profile: "operator" };

const makeTicket = (over: any = {}) => ({
  id: 77,
  whatsappId: 8,
  isGroup: false,
  update: jest.fn(),
  contact: { id: 500, name: "Fulano", number: "5547999990000", lid: null, isGroup: false },
  whatsapp: { id: 8, name: "ARTHUR 1827", status: "CONNECTED", sector: "Junior" },
  ...over
});

const expectAppError = async (p: Promise<any>, code: string, status: number) => {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).message).toBe(code);
    expect((err as AppError).statusCode).toBe(status);
    return;
  }
  throw new Error(`esperava ${code}`);
};

describe("AuditSendPolicy", () => {
  const base = {
    user: ADMIN,
    whatsappStatus: "CONNECTED",
    sessionActive: true,
    isGroup: false,
    archivedState: "livre" as const,
    confirmArchived: false,
    body: "oi"
  };

  it("admin com conexão ativa pode enviar", () => {
    expect(evaluateAuditSend(base)).toEqual({ ok: true });
    expect(evaluateAuditSend({ ...base, user: MASTER })).toEqual({ ok: true });
  });

  it("não-admin é bloqueado (403)", () => {
    for (const user of [CONTROL_HIGH, OPERATOR, undefined]) {
      expect(evaluateAuditSend({ ...base, user })).toEqual({
        ok: false,
        code: "ERR_AUDIT_SEND_FORBIDDEN",
        status: 403
      });
    }
  });

  it("corpo vazio ou longo demais é recusado", () => {
    expect(evaluateAuditSend({ ...base, body: "   \n " })).toMatchObject({ code: "ERR_AUDIT_EMPTY_BODY" });
    expect(evaluateAuditSend({ ...base, body: "x".repeat(4097) })).toMatchObject({ code: "ERR_AUDIT_BODY_TOO_LONG" });
  });

  it("conexão desconectada ou sem sessão é recusada (409)", () => {
    for (const s of ["DISCONNECTED", "qrcode", "archived", "OPENING", ""]) {
      expect(evaluateAuditSend({ ...base, whatsappStatus: s })).toMatchObject({
        code: "ERR_AUDIT_WHATSAPP_DISCONNECTED",
        status: 409
      });
    }
    expect(evaluateAuditSend({ ...base, sessionActive: false })).toMatchObject({
      code: "ERR_AUDIT_WHATSAPP_DISCONNECTED"
    });
  });

  it("arquivada exige confirmação explícita (true estrito)", () => {
    const arq = { ...base, archivedState: "arquivada" as const };
    expect(evaluateAuditSend(arq)).toMatchObject({ code: "ERR_AUDIT_ARCHIVED_CONFIRM", status: 409 });
    expect(evaluateAuditSend({ ...arq, confirmArchived: "true" as any })).toMatchObject({
      code: "ERR_AUDIT_ARCHIVED_CONFIRM"
    });
    expect(evaluateAuditSend({ ...arq, confirmArchived: true })).toEqual({ ok: true });
  });

  it("estado desconhecido também exige confirmação", () => {
    const desc = { ...base, archivedState: "desconhecido" as const };
    expect(evaluateAuditSend(desc)).toMatchObject({ code: "ERR_AUDIT_ARCHIVED_CONFIRM", status: 409 });
    expect(evaluateAuditSend({ ...desc, confirmArchived: true })).toEqual({ ok: true });
  });

  it("grupo é recusado", () => {
    expect(evaluateAuditSend({ ...base, isGroup: true })).toMatchObject({ code: "ERR_AUDIT_GROUP_NOT_ALLOWED" });
  });

  it("combina fontes de arquivada", () => {
    expect(combineArchivedState(true, "sem_fonte")).toBe("arquivada");
    expect(combineArchivedState(false, "arquivada")).toBe("arquivada");
    expect(combineArchivedState(false, "sem_fonte")).toBe("livre");
    expect(combineArchivedState(undefined, "livre")).toBe("livre");
    expect(combineArchivedState(undefined, "sem_fonte")).toBe("desconhecido");
  });

  it("limitador por destino: intervalo mínimo e teto por janela", () => {
    const lim = new DestinationLimiter();
    process.env.AUDIT_SEND_MIN_INTERVAL_MS = "3000";
    process.env.AUDIT_SEND_MAX_PER_WINDOW = "3";
    process.env.AUDIT_SEND_WINDOW_MS = "60000";
    const t0 = 1_000_000;
    expect(lim.check("8:1", t0).ok).toBe(true);
    lim.record("8:1", t0);
    expect(lim.check("8:1", t0 + 1000)).toEqual({ ok: false, retryAfterMs: 2000 });
    expect(lim.check("8:2", t0 + 1000).ok).toBe(true);
    lim.record("8:1", t0 + 4000);
    lim.record("8:1", t0 + 8000);
    expect(lim.check("8:1", t0 + 12000).ok).toBe(false);
    expect(lim.check("8:1", t0 + 61000).ok).toBe(true);
    delete process.env.AUDIT_SEND_MIN_INTERVAL_MS;
    delete process.env.AUDIT_SEND_MAX_PER_WINDOW;
    delete process.env.AUDIT_SEND_WINDOW_MS;
  });
});

describe("SendAuditMessageService", () => {
  beforeEach(() => {
    auditDestinationLimiter.reset();
    mockTicketFind.mockReset();
    mockUserFind.mockReset().mockResolvedValue({ id: 1, name: "Operador", email: "op@x.com" });
    mockLogCreate.mockReset().mockResolvedValue({});
    mockSend.mockReset().mockResolvedValue({ id: "3EB0ABC" });
    mockStoreArchived.mockReset().mockReturnValue(undefined);
    mockActive.mockReset().mockReturnValue(true);
    mockSituacao.mockReset().mockReturnValue("sem_fonte");
  });

  it("envia pelo serviço normal com o ticket (conexão do ticket) e grava log 'sent'", async () => {
    const ticket = makeTicket();
    mockTicketFind.mockResolvedValue(ticket);
    await expectAppError(
      sendAuditMessage({ user: ADMIN, ticketId: 77, body: "Olá" }),
      "ERR_AUDIT_ARCHIVED_CONFIRM",
      409
    );
    expect(mockSend).not.toHaveBeenCalled();
    const r = await sendAuditMessage({ user: ADMIN, ticketId: 77, body: "Olá", ip: "1.2.3.4", confirmArchived: true });
    expect(r).toEqual({ messageId: "3EB0ABC", ticketId: 77, archivedState: "desconhecido" });
    expect(mockSend).toHaveBeenCalledWith({ body: "Olá", ticket });
    expect(mockLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "sent",
        messageId: "3EB0ABC",
        userId: 1,
        userName: "Operador",
        whatsappId: 8,
        whatsappName: "ARTHUR 1827",
        ticketId: 77,
        contactId: 500,
        contactNumber: "5547999990000",
        ip: "1.2.3.4"
      })
    );
  });

  it("não-admin recebe 403 no backend e nada é enviado", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    await expectAppError(
      sendAuditMessage({ user: CONTROL_HIGH, ticketId: 77, body: "x" }),
      "ERR_AUDIT_SEND_FORBIDDEN",
      403
    );
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({ status: "blocked", errorCode: "ERR_AUDIT_SEND_FORBIDDEN" })
    );
  });

  it("sem acesso à conexão: 403 antes de qualquer coisa", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    await expectAppError(sendAuditMessage({ user: OPERATOR, ticketId: 77, body: "x" }), "ERR_NO_PERMISSION", 403);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("conversa arquivada sem confirmação: 409; com confirmação: envia", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    mockStoreArchived.mockReturnValue(true);
    await expectAppError(
      sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x" }),
      "ERR_AUDIT_ARCHIVED_CONFIRM",
      409
    );
    expect(mockSend).not.toHaveBeenCalled();
    const r = await sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x", confirmArchived: true });
    expect(r.archivedState).toBe("arquivada");
    expect(mockLogCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "sent", confirmedArchived: true, archivedState: "arquivada" })
    );
  });

  it("arquivada pela fonte do retorno_ia também exige confirmação", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    mockSituacao.mockImplementation((_c: number, jid: string) =>
      jid === "5547999990000@s.whatsapp.net" ? "arquivada" : "sem_fonte"
    );
    await expectAppError(sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x" }), "ERR_AUDIT_ARCHIVED_CONFIRM", 409);
  });

  it("conexão desconectada: 409 e nada enviado", async () => {
    mockTicketFind.mockResolvedValue(
      makeTicket({ whatsapp: { id: 8, name: "ARTHUR 1827", status: "qrcode", sector: "Junior" } })
    );
    await expectAppError(
      sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x" }),
      "ERR_AUDIT_WHATSAPP_DISCONNECTED",
      409
    );
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("conversa confirmada livre envia sem confirmação", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    mockStoreArchived.mockReturnValue(false);
    const r = await sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x" });
    expect(r.archivedState).toBe("livre");
  });

  it("limite por destino: segundo envio imediato recebe 429", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    mockStoreArchived.mockReturnValue(false);
    await sendAuditMessage({ user: ADMIN, ticketId: 77, body: "1" });
    await expectAppError(sendAuditMessage({ user: ADMIN, ticketId: 77, body: "2" }), "ERR_AUDIT_RATE_LIMIT", 429);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("falha do provider grava log 'failed' e propaga erro", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    mockStoreArchived.mockReturnValue(false);
    mockSend.mockRejectedValue(new AppError("ERR_SENDING_WAPP_MSG"));
    await expectAppError(sendAuditMessage({ user: ADMIN, ticketId: 77, body: "x" }), "ERR_SENDING_WAPP_MSG", 400);
    expect(mockLogCreate).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", errorCode: "ERR_SENDING_WAPP_MSG" })
    );
  });

  it("status: admin conectado pode; desconectado mostra motivo; não-admin não pode", async () => {
    mockTicketFind.mockResolvedValue(makeTicket());
    expect(await getAuditSendStatus(ADMIN, 77)).toMatchObject({ canSend: true, reason: null, connected: true });
    expect(await getAuditSendStatus(CONTROL_HIGH, 77)).toMatchObject({ canSend: false, allowed: false });
    mockTicketFind.mockResolvedValue(
      makeTicket({ whatsapp: { id: 8, name: "ARTHUR 1827", status: "qrcode", sector: "Junior" } })
    );
    expect(await getAuditSendStatus(ADMIN, 77)).toMatchObject({
      canSend: false,
      connected: false,
      reason: "Conexão aguardando leitura do QR Code."
    });
    mockTicketFind.mockResolvedValue(makeTicket());
    mockActive.mockReturnValue(false);
    expect(await getAuditSendStatus(ADMIN, 77)).toMatchObject({
      canSend: false,
      reason: "Sessão da conexão não está ativa no servidor."
    });
  });
});

import AppError from "../../errors/AppError";
import AuditSendLog from "../../models/AuditSendLog";
import Contact from "../../models/Contact";
import Ticket from "../../models/Ticket";
import User from "../../models/User";
import Whatsapp from "../../models/Whatsapp";
import { logger } from "../../utils/logger";
import { situacaoArquivo } from "../../helpers/retornoIaArquivo";
import {
  getStoreChatArchived,
  hasActiveSession
} from "../../providers/WhatsApp/Implementations/whaileys";
import SendWhatsAppMessage from "../WbotServices/SendWhatsAppMessage";
import {
  canAccessWhatsapp,
  WhatsappAccessUser
} from "../WhatsappService/WhatsappAccessPolicy";
import {
  ArchivedState,
  auditDestinationLimiter,
  canSendFromAudit,
  combineArchivedState,
  disconnectedReason,
  evaluateAuditSend,
  isConnectedStatus
} from "./AuditSendPolicy";

// Envio de mensagem pela tela de Auditoria. Usa o MESMO serviço de envio do
// atendimento (SendWhatsAppMessage), pela conexão (whatsappId) do próprio ticket.
// A mensagem enviada volta pelo messages.upsert (fromMe) como qualquer envio humano:
// não passa pelo registro de envios dos robôs (retorno_ia / Marcela).

// Cria a tabela se a migração ainda não rodou (sync só faz CREATE TABLE IF NOT EXISTS).
let tableReady = false;
const ensureTable = async (): Promise<void> => {
  if (tableReady) return;
  await AuditSendLog.sync();
  tableReady = true;
};

const loadTicket = async (ticketId: number | string): Promise<Ticket> => {
  const ticket = await Ticket.findByPk(ticketId, {
    include: [
      {
        model: Contact,
        as: "contact",
        attributes: ["id", "name", "number", "lid", "isGroup"]
      },
      { model: Whatsapp, as: "whatsapp" }
    ]
  });
  if (!ticket || !ticket.whatsapp || !ticket.contact) {
    throw new AppError("ERR_NO_TICKET_FOUND", 404);
  }
  return ticket;
};

export const archivedStateFor = (ticket: Ticket): ArchivedState => {
  const { contact } = ticket;
  const jids = [
    contact.number ? `${contact.number}@s.whatsapp.net` : "",
    contact.lid ? (contact.lid.includes("@") ? contact.lid : `${contact.lid}@lid`) : ""
  ].filter(Boolean);
  let fromStore: boolean | undefined;
  try {
    fromStore = getStoreChatArchived(ticket.whatsappId, jids);
  } catch (_err) {
    fromStore = undefined;
  }
  let fromArquivo: "arquivada" | "livre" | "sem_fonte" = "sem_fonte";
  for (const jid of jids) {
    const s = situacaoArquivo(ticket.whatsappId, jid);
    if (s === "arquivada") {
      fromArquivo = "arquivada";
      break;
    }
    if (s === "livre") fromArquivo = "livre";
  }
  return combineArchivedState(fromStore, fromArquivo);
};

export interface AuditSendStatus {
  ticketId: number;
  whatsappId: number;
  whatsappName: string;
  canSend: boolean;
  allowed: boolean;
  connected: boolean;
  reason: string | null;
  archivedState: ArchivedState;
  isGroup: boolean;
}

export const getAuditSendStatus = async (
  user: WhatsappAccessUser,
  ticketId: number | string
): Promise<AuditSendStatus> => {
  const ticket = await loadTicket(ticketId);
  if (!canAccessWhatsapp(user, ticket.whatsapp)) {
    throw new AppError("ERR_NO_PERMISSION", 403);
  }
  const allowed = canSendFromAudit(user);
  const connected =
    isConnectedStatus(ticket.whatsapp.status) && hasActiveSession(ticket.whatsappId);
  const isGroup = Boolean(ticket.isGroup || ticket.contact.isGroup);

  let reason: string | null = null;
  if (!allowed) reason = "Seu perfil não tem permissão para enviar pela Auditoria.";
  else if (isGroup) reason = "Envio pela Auditoria não é permitido em grupos.";
  else if (!connected) {
    reason = isConnectedStatus(ticket.whatsapp.status)
      ? "Sessão da conexão não está ativa no servidor."
      : disconnectedReason(ticket.whatsapp.status);
  }

  return {
    ticketId: ticket.id,
    whatsappId: ticket.whatsappId,
    whatsappName: ticket.whatsapp.name,
    canSend: allowed && connected && !isGroup,
    allowed,
    connected,
    reason,
    archivedState: archivedStateFor(ticket),
    isGroup
  };
};

interface SendRequest {
  user: WhatsappAccessUser;
  ticketId: number | string;
  body: string;
  confirmArchived?: boolean;
  ip?: string;
}

const writeLog = async (data: Partial<AuditSendLog>): Promise<void> => {
  try {
    await ensureTable();
    await AuditSendLog.create(data as any);
  } catch (err) {
    logger.error({ info: "[AuditSend] Falha ao gravar log de auditoria", err });
  }
};

export const sendAuditMessage = async ({
  user,
  ticketId,
  body,
  confirmArchived = false,
  ip
}: SendRequest): Promise<{ messageId: string; ticketId: number; archivedState: ArchivedState }> => {
  const ticket = await loadTicket(ticketId);
  if (!canAccessWhatsapp(user, ticket.whatsapp)) {
    throw new AppError("ERR_NO_PERMISSION", 403);
  }

  const dbUser = user.id
    ? await User.findByPk(user.id, { attributes: ["id", "name", "email"] })
    : null;
  const text = typeof body === "string" ? body : "";
  const archivedState = archivedStateFor(ticket);
  const base: Partial<AuditSendLog> = {
    userId: Number(user.id) || (null as any),
    userName: dbUser?.name || "",
    userEmail: String(user.email || dbUser?.email || ""),
    userProfile: String(user.profile || ""),
    whatsappId: ticket.whatsappId,
    whatsappName: ticket.whatsapp.name,
    ticketId: ticket.id,
    contactId: ticket.contact.id,
    contactNumber: ticket.contact.number,
    body: text.slice(0, 4096),
    archivedState,
    confirmedArchived: confirmArchived === true,
    ip: ip || ""
  };

  const decision = evaluateAuditSend({
    user,
    whatsappStatus: ticket.whatsapp.status,
    sessionActive: hasActiveSession(ticket.whatsappId),
    isGroup: Boolean(ticket.isGroup || ticket.contact.isGroup),
    archivedState,
    confirmArchived: confirmArchived === true,
    body: text
  });
  if (!decision.ok) {
    await writeLog({ ...base, status: "blocked", errorCode: decision.code });
    throw new AppError(decision.code, decision.status);
  }

  const limiterKey = `${ticket.whatsappId}:${ticket.contact.id}`;
  const limit = auditDestinationLimiter.check(limiterKey);
  if (!limit.ok) {
    await writeLog({ ...base, status: "blocked", errorCode: "ERR_AUDIT_RATE_LIMIT" });
    throw new AppError("ERR_AUDIT_RATE_LIMIT", 429);
  }
  auditDestinationLimiter.record(limiterKey);

  try {
    // SendWhatsAppMessage precisa de ticket.contact (number) e ticket.whatsappId.
    const sent = await SendWhatsAppMessage({ body: text, ticket });
    await writeLog({ ...base, status: "sent", messageId: sent.id });
    logger.info({
      info: "[AuditSend] Mensagem enviada pela Auditoria",
      userId: user.id,
      whatsappId: ticket.whatsappId,
      ticketId: ticket.id,
      contactId: ticket.contact.id,
      messageId: sent.id,
      archivedState
    });
    return { messageId: sent.id, ticketId: ticket.id, archivedState };
  } catch (err: any) {
    const code = err instanceof AppError ? err.message : "ERR_SENDING_WAPP_MSG";
    await writeLog({ ...base, status: "failed", errorCode: code });
    throw err instanceof AppError ? err : new AppError("ERR_SENDING_WAPP_MSG");
  }
};

// Mapa messageId -> quem enviou pela Auditoria, para marcar as bolhas na tela.
export const auditSendersFor = async (
  messageIds: string[]
): Promise<Record<string, { userName: string; createdAt: Date }>> => {
  const ids = Array.from(new Set(messageIds.filter(Boolean)));
  if (!ids.length) return {};
  try {
    await ensureTable();
    const rows = await AuditSendLog.findAll({
      where: { messageId: ids, status: "sent" },
      attributes: ["messageId", "userName", "userEmail", "createdAt"]
    });
    const out: Record<string, { userName: string; createdAt: Date }> = {};
    rows.forEach(r => {
      out[r.messageId] = { userName: r.userName || r.userEmail, createdAt: r.createdAt };
    });
    return out;
  } catch (err) {
    logger.debug({ info: "[AuditSend] auditSendersFor falhou", err });
    return {};
  }
};

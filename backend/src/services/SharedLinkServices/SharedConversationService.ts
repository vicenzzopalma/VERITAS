import fs from "fs";
import path from "path";
import { Op } from "sequelize";
import AppError from "../../errors/AppError";
import SharedConversationLink from "../../models/SharedConversationLink";
import Ticket from "../../models/Ticket";
import Contact from "../../models/Contact";
import Whatsapp from "../../models/Whatsapp";
import Message from "../../models/Message";
import uploadConfig from "../../config/upload";
import { notHiddenMessageId } from "../../helpers/hiddenMessages";
import {
  expiresAtFor,
  generateToken,
  hashToken,
  isWellFormedMessageId,
  isWellFormedToken,
  connectionNumberFromSession,
  linkState,
  Validity
} from "./SharedLinkCore";

interface CreateInput {
  ticketId: number;
  validity: Validity;
  user?: { id?: number | string; name?: string };
}

/** Cria o link. Devolve o token em claro UMA vez (o banco guarda só o hash). */
export const createSharedLink = async ({
  ticketId,
  validity,
  user
}: CreateInput): Promise<{ link: SharedConversationLink; token: string }> => {
  const ticket = await Ticket.findByPk(ticketId, {
    attributes: ["id", "contactId", "whatsappId"]
  });
  if (!ticket || !ticket.contactId || !ticket.whatsappId) {
    throw new AppError("ERR_NO_TICKET_FOUND", 404);
  }
  const token = generateToken();
  const link = await SharedConversationLink.create({
    tokenHash: hashToken(token),
    contactId: ticket.contactId,
    whatsappId: ticket.whatsappId,
    ticketId: ticket.id,
    createdBy: user?.id ? Number(user.id) : null,
    createdByName: user?.name || null,
    expiresAt: expiresAtFor(validity),
    accessCount: 0
  } as any);
  return { link, token };
};

/**
 * Resolve o token. Desconhecido/malformado: 404. Revogado/expirado: 410.
 * Nunca diz qual conversa é quando falha.
 */
export const resolveSharedLink = async (
  token: unknown
): Promise<SharedConversationLink> => {
  if (!isWellFormedToken(token)) throw new AppError("ERR_LINK_NOT_FOUND", 404);
  const link = await SharedConversationLink.findOne({
    where: { tokenHash: hashToken(token) }
  });
  if (!link) throw new AppError("ERR_LINK_NOT_FOUND", 404);
  if (linkState(link) !== "active") throw new AppError("ERR_LINK_GONE", 410);
  return link;
};

export const registerAccess = async (link: SharedConversationLink): Promise<void> => {
  try {
    await SharedConversationLink.update(
      {
        lastAccessAt: new Date(),
        accessCount: (link.accessCount || 0) + 1
      } as any,
      { where: { id: link.id } }
    );
  } catch {
    // contagem de acesso nunca derruba a página
  }
};

const ticketIdsOf = async (link: SharedConversationLink): Promise<number[]> => {
  const tickets = await Ticket.findAll({
    where: { contactId: link.contactId, whatsappId: link.whatsappId },
    attributes: ["id"]
  });
  return tickets.map(t => t.id);
};

export interface SharedConversation {
  contact: { name: string; number: string; isGroup: boolean };
  whatsapp: { name: string; number: string };
  messages: Message[];
}

/** Só as mensagens dos tickets do contato nessa conexão, sem as escondidas. */
export const loadSharedConversation = async (
  link: SharedConversationLink
): Promise<SharedConversation> => {
  const [contact, whatsapp, ticketIds] = await Promise.all([
    Contact.findByPk(link.contactId, { attributes: ["id", "name", "number", "isGroup"] }),
    Whatsapp.findByPk(link.whatsappId, { attributes: ["id", "name", "session"] }),
    ticketIdsOf(link)
  ]);
  const messages = ticketIds.length
    ? await Message.findAll({
        where: { ticketId: { [Op.in]: ticketIds }, id: notHiddenMessageId() },
        include: [{ model: Contact, as: "contact", attributes: ["id", "name", "number"] }],
        order: [["createdAt", "ASC"]]
      })
    : [];
  return {
    contact: {
      name: contact?.name || "",
      number: contact?.number || "",
      isGroup: Boolean(contact?.isGroup)
    },
    whatsapp: {
      name: whatsapp?.name || "",
      number: connectionNumberFromSession((whatsapp as any)?.session)
    },
    messages
  };
};

/**
 * Caminho do arquivo de mídia de UMA mensagem da conversa do link.
 * Mensagem de outra conversa, escondida, sem mídia, URL externa ou arquivo
 * fora da pasta public: 404.
 */
export const resolveSharedMedia = async (
  link: SharedConversationLink,
  messageId: unknown
): Promise<{ filePath: string; fileName: string; mediaType: string }> => {
  if (!isWellFormedMessageId(messageId)) throw new AppError("ERR_MEDIA_NOT_FOUND", 404);
  const ticketIds = await ticketIdsOf(link);
  if (!ticketIds.length) throw new AppError("ERR_MEDIA_NOT_FOUND", 404);
  const message = await Message.findOne({
    where: {
      [Op.and]: [
        { id: messageId },
        { id: notHiddenMessageId() },
        { ticketId: { [Op.in]: ticketIds } }
      ]
    } as any
  });
  const raw = message ? (message.getDataValue("mediaUrl") as string | null) : null;
  if (!message || !raw || /^https?:\/\//i.test(raw)) {
    throw new AppError("ERR_MEDIA_NOT_FOUND", 404);
  }
  const base = path.resolve(uploadConfig.directory);
  const filePath = path.resolve(base, raw);
  if (!filePath.startsWith(base + path.sep) || !fs.existsSync(filePath)) {
    throw new AppError("ERR_MEDIA_NOT_FOUND", 404);
  }
  if (!fs.statSync(filePath).isFile()) throw new AppError("ERR_MEDIA_NOT_FOUND", 404);
  return {
    filePath,
    fileName: path.basename(filePath),
    mediaType: message.mediaType || ""
  };
};

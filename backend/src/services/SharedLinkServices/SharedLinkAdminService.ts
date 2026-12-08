import { Op } from "sequelize";
import AppError from "../../errors/AppError";
import SharedConversationLink from "../../models/SharedConversationLink";
import SharedConversationAccess from "../../models/SharedConversationAccess";
import Ticket from "../../models/Ticket";
import User from "../../models/User";
import {
  MASTER_ADMIN_PROFILE,
  OPERATIONAL_ADMIN_PROFILE
} from "../WhatsappService/WhatsappAccessPolicy";
import { createSharedLink } from "./SharedConversationService";
import { isValidity } from "./SharedLinkCore";

// Gestão (autenticada) dos links externos: criar, listar por conversa, revogar.
// Só admin_master e admin_operational ("admin" legado vira operacional no isAuth).

export const SHARE_ADMIN_PROFILES = [MASTER_ADMIN_PROFILE, OPERATIONAL_ADMIN_PROFILE, "admin"];

export const canManageSharedLinks = (user?: { profile?: string } | null): boolean =>
  Boolean(user && SHARE_ADMIN_PROFILES.includes(String(user.profile || "")));

const assertCanManage = (user?: { profile?: string } | null): void => {
  if (!canManageSharedLinks(user)) throw new AppError("ERR_NO_PERMISSION", 403);
};

export interface SharedLinkView {
  id: number;
  ticketId: number | null;
  contactId: number;
  whatsappId: number;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  lastAccessAt: Date | null;
  accessCount: number;
}

const view = (l: SharedConversationLink): SharedLinkView => ({
  id: l.id,
  ticketId: l.ticketId ?? null,
  contactId: l.contactId,
  whatsappId: l.whatsappId,
  createdBy: l.createdBy ?? null,
  createdByName: l.createdByName ?? null,
  createdAt: l.createdAt,
  expiresAt: l.expiresAt ?? null,
  lastAccessAt: l.lastAccessAt ?? null,
  accessCount: Number(l.accessCount || 0)
});

const conversationOfTicket = async (
  ticketId: unknown
): Promise<{ contactId: number; whatsappId: number }> => {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0) throw new AppError("ERR_NO_TICKET_FOUND", 404);
  const ticket = await Ticket.findByPk(id, { attributes: ["id", "contactId", "whatsappId"] });
  if (!ticket || !ticket.contactId || !ticket.whatsappId) {
    throw new AppError("ERR_NO_TICKET_FOUND", 404);
  }
  return { contactId: ticket.contactId, whatsappId: ticket.whatsappId };
};

export const createLinkForUser = async (
  user: { id?: number | string; profile?: string } | undefined,
  ticketId: unknown,
  validity: unknown
): Promise<{ link: SharedLinkView; token: string }> => {
  assertCanManage(user);
  if (!isValidity(validity)) throw new AppError("ERR_INVALID_VALIDITY", 400);
  await conversationOfTicket(ticketId);
  let name: string | undefined;
  try {
    const u = await User.findByPk(Number(user?.id), { attributes: ["id", "name"] });
    name = u?.name || undefined;
  } catch {
    name = undefined;
  }
  const { link, token } = await createSharedLink({
    ticketId: Number(ticketId),
    validity,
    user: { id: user?.id, name }
  });
  return { link: view(link), token };
};

/** Links ATIVOS (não revogados, não expirados) da conversa do ticket. */
export const listActiveLinksForTicket = async (
  user: { profile?: string } | undefined,
  ticketId: unknown,
  now = new Date()
): Promise<SharedLinkView[]> => {
  assertCanManage(user);
  const { contactId, whatsappId } = await conversationOfTicket(ticketId);
  const links = await SharedConversationLink.findAll({
    where: {
      contactId,
      whatsappId,
      revokedAt: { [Op.is]: null as any },
      [Op.or]: [{ expiresAt: { [Op.is]: null as any } }, { expiresAt: { [Op.gt]: now } }]
    } as any,
    order: [["createdAt", "DESC"]]
  });
  return links.map(view);
};

export const revokeLink = async (
  user: { id?: number | string; profile?: string } | undefined,
  linkId: unknown
): Promise<SharedLinkView> => {
  assertCanManage(user);
  const id = Number(linkId);
  if (!Number.isInteger(id) || id <= 0) throw new AppError("ERR_LINK_NOT_FOUND", 404);
  const link = await SharedConversationLink.findByPk(id);
  if (!link) throw new AppError("ERR_LINK_NOT_FOUND", 404);
  if (!link.revokedAt) {
    await link.update({ revokedAt: new Date(), revokedBy: user?.id ? Number(user.id) : null } as any);
  }
  return view(link);
};

/** Registra o acesso (página ou zip). Nunca derruba a resposta. */
export const logAccess = async (
  linkId: number,
  kind: "page" | "zip",
  ip: string,
  userAgent: string
): Promise<void> => {
  try {
    await SharedConversationAccess.create({
      linkId,
      kind,
      ip: String(ip || "").slice(0, 64),
      userAgent: String(userAgent || "").slice(0, 300)
    } as any);
  } catch {
    // registro de acesso é auxiliar
  }
};

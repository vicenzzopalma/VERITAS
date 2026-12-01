import { Request, Response } from "express";
import ListAuditDevicesService from "../services/AuditServices/ListAuditDevicesService";
import ListAuditChatsService from "../services/AuditServices/ListAuditChatsService";
import ListAuditMessagesService from "../services/AuditServices/ListAuditMessagesService";
import ExportAuditService from "../services/AuditServices/ExportAuditService";
import SearchGlobalAuditService from "../services/AuditServices/SearchGlobalAuditService";
import {
  canAccessWhatsapp,
  canConfigureSector,
  isAnyAdmin
} from "../services/WhatsappService/WhatsappAccessPolicy";
import Whatsapp from "../models/Whatsapp";
import Ticket from "../models/Ticket";
import AppError from "../errors/AppError";
import {
  auditSendersFor,
  getAuditSendStatus,
  sendAuditMessage
} from "../services/AuditServices/SendAuditMessageService";

export const indexDevices = async (req: Request, res: Response): Promise<Response> => {
  const devices = await ListAuditDevicesService({ user: req.user });
  return res.json(devices);
};

export const listChats = async (req: Request, res: Response): Promise<Response> => {
  const { whatsappId } = req.params;

  const whatsapp = await Whatsapp.findByPk(whatsappId);
  if (!whatsapp || !canAccessWhatsapp(req.user, whatsapp)) {
    throw new AppError("ERR_NO_PERMISSION", 403);
  }

  const { search, pageNumber, limit } = req.query as {
    search?: string;
    pageNumber?: string;
    limit?: string;
  };

  const { chats, count, hasMore } = await ListAuditChatsService({
    whatsappId,
    search,
    pageNumber,
    limit: limit ? Number(limit) : 40
  });

  return res.json({ chats, count, hasMore });
};

export const searchGlobal = async (req: Request, res: Response): Promise<Response> => {
  const { search, limit, mode, whatsappId } = req.query as {
    search?: string;
    limit?: string;
    mode?: string;
    whatsappId?: string;
  };

  const results = await SearchGlobalAuditService({
    search: search || "",
    mode: mode === "message" ? "message" : "contact",
    whatsappId: whatsappId || undefined,
    limit: limit ? Number(limit) : 30,
    user: req.user
  });

  return res.json(results);
};

export const listMessages = async (req: Request, res: Response): Promise<Response> => {
  const {
    whatsappId,
    ticketId,
    search,
    startDate,
    endDate,
    onlyDeleted,
    mediaType,
    pageNumber,
    limit
  } = req.query as {
    whatsappId?: string;
    ticketId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    onlyDeleted?: string;
    mediaType?: string;
    pageNumber?: string;
    limit?: string;
  };

  if (whatsappId) {
    const whatsapp = await Whatsapp.findByPk(whatsappId);
    if (!whatsapp || !canAccessWhatsapp(req.user, whatsapp)) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
  }

  if (ticketId) {
    const ticket = await Ticket.findByPk(ticketId, {
      include: [{ model: Whatsapp, as: "whatsapp" }]
    });
    if (!ticket || !ticket.whatsapp || !canAccessWhatsapp(req.user, ticket.whatsapp)) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
  }

  const result = await ListAuditMessagesService({
    whatsappId,
    ticketId,
    search,
    startDate,
    endDate,
    onlyDeleted,
    mediaType,
    pageNumber,
    limit: limit ? Number(limit) : 2000,
    user: req.user
  });

  const ids = Array.isArray((result as any)?.messages)
    ? (result as any).messages.map((m: any) => String(m.id))
    : [];
  const auditSenders = await auditSendersFor(ids);

  return res.json({ ...(result as any), auditSenders });
};

export const sendStatus = async (req: Request, res: Response): Promise<Response> => {
  const { ticketId } = req.query as { ticketId?: string };
  if (!ticketId) throw new AppError("ERR_NO_TICKET_FOUND", 400);
  const status = await getAuditSendStatus(req.user, ticketId);
  return res.json(status);
};

export const sendMessage = async (req: Request, res: Response): Promise<Response> => {
  const { ticketId, body, confirmArchived } = (req.body || {}) as {
    ticketId?: number | string;
    body?: string;
    confirmArchived?: boolean;
  };
  if (!ticketId) throw new AppError("ERR_NO_TICKET_FOUND", 400);
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const result = await sendAuditMessage({
    user: req.user,
    ticketId,
    body: typeof body === "string" ? body : "",
    confirmArchived: confirmArchived === true,
    ip: String(req.headers["cf-connecting-ip"] || forwarded || req.ip || "")
  });
  return res.status(201).json(result);
};

export const exportAudit = async (req: Request, res: Response): Promise<void> => {
  const {
    whatsappId,
    ticketId,
    contactId,
    contactNumber,
    search,
    startDate,
    endDate,
    onlyDeleted,
    mediaType,
    format,
    imageLimit,
    part,
    download
  } = req.query as {
    whatsappId?: string;
    ticketId?: string;
    contactId?: string;
    contactNumber?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    onlyDeleted?: string;
    mediaType?: string;
    format?: "csv" | "txt" | "json" | "html" | "pdf";
    imageLimit?: string;
    part?: string;
    download?: string;
  };

  if (whatsappId) {
    const whatsapp = await Whatsapp.findByPk(whatsappId);
    if (!whatsapp || !canAccessWhatsapp(req.user, whatsapp)) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
    if (!canConfigureSector(req.user, whatsapp.sector || "")) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
  } else if (ticketId) {
    const ticket = await Ticket.findByPk(ticketId, {
      include: [{ model: Whatsapp, as: "whatsapp" }]
    });
    if (!ticket || !ticket.whatsapp || !canAccessWhatsapp(req.user, ticket.whatsapp)) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
    if (!canConfigureSector(req.user, ticket.whatsapp.sector || "")) {
      throw new AppError("ERR_NO_PERMISSION", 403);
    }
  } else if (!isAnyAdmin(req.user)) {
    throw new AppError("ERR_NO_PERMISSION", 403);
  }

  const { filename, contentType, data } = await ExportAuditService({
    whatsappId,
    ticketId,
    contactId,
    contactNumber,
    search,
    startDate,
    endDate,
    onlyDeleted,
    mediaType,
    format: (format as any) || "html",
    imageLimit,
    part
  });

  const isDownload = download === "true" || format === "csv" || format === "txt" || format === "json";
  const disposition = isDownload ? "attachment" : "inline";

  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `${disposition}; filename="${filename}"`);
  res.setHeader(
    "Content-Security-Policy",
    "default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval'; script-src-attr * 'unsafe-inline'; style-src * 'unsafe-inline' https:; img-src * data: blob:;"
  );
  res.send(data);
};
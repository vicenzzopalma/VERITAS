import { Request, Response } from "express";
import {
  createLinkForUser,
  listActiveLinksForTicket,
  revokeLink
} from "../services/SharedLinkServices/SharedLinkAdminService";

// O token aparece só na resposta da criação; não vai para log nem para o banco.
export const store = async (req: Request, res: Response): Promise<Response> => {
  const { ticketId, validity } = req.body || {};
  const { link, token } = await createLinkForUser(req.user as any, ticketId, validity);
  const path = `/compartilhado/${token}`;
  res.setHeader("Cache-Control", "no-store");
  return res.status(201).json({ link, path });
};

export const index = async (req: Request, res: Response): Promise<Response> => {
  const links = await listActiveLinksForTicket(req.user as any, req.query.ticketId);
  res.setHeader("Cache-Control", "no-store");
  return res.json({ links });
};

export const remove = async (req: Request, res: Response): Promise<Response> => {
  const link = await revokeLink(req.user as any, req.params.linkId);
  return res.json({ link, revoked: true });
};

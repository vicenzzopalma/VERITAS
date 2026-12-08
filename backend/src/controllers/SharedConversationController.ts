import { Request, Response, NextFunction } from "express";
import AppError from "../errors/AppError";
import {
  loadSharedConversation,
  registerAccess,
  resolveSharedLink,
  resolveSharedMedia
} from "../services/SharedLinkServices/SharedConversationService";
import {
  renderGonePage,
  renderSharedConversation
} from "../services/SharedLinkServices/renderSharedConversation";

// Cabeçalhos de toda resposta pública: sem indexação, sem cache compartilhado,
// sem vazar a URL com token por Referer.
export const publicHeaders = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "private, no-store");
  next();
};

const statusOf = (err: any): 404 | 410 | null =>
  err instanceof AppError && (err.statusCode === 404 || err.statusCode === 410)
    ? (err.statusCode as 404 | 410)
    : null;

export const showPage = async (req: Request, res: Response): Promise<Response | void> => {
  const { token } = req.params;
  let link;
  try {
    link = await resolveSharedLink(token);
  } catch (err) {
    const st = statusOf(err);
    if (st) return res.status(st).type("html").send(renderGonePage(st));
    throw err;
  }
  await registerAccess(link);
  const conv = await loadSharedConversation(link);
  const base = `/compartilhado/${encodeURIComponent(token)}`;
  const html = renderSharedConversation(conv, {
    mediaUrl: (id, download) =>
      `${base}/midia/${encodeURIComponent(id)}${download ? "?download=1" : ""}`
  });
  return res.status(200).type("html").send(html);
};

export const showMedia = async (req: Request, res: Response): Promise<Response | void> => {
  const { token, messageId } = req.params;
  let media;
  try {
    const link = await resolveSharedLink(token);
    media = await resolveSharedMedia(link, messageId);
  } catch (err) {
    const st = statusOf(err);
    if (st) return res.status(st).json({ error: st === 410 ? "ERR_LINK_GONE" : "ERR_NOT_FOUND" });
    throw err;
  }
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (String(req.query.download || "") === "1") {
    return res.download(media.filePath, media.fileName, { dotfiles: "allow" });
  }
  return res.sendFile(media.filePath, { dotfiles: "allow" });
};

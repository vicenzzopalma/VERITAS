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
import {
  writeConversationZip,
  zipFileNameFor
} from "../services/SharedLinkServices/SharedConversationZip";
import { logAccess } from "../services/SharedLinkServices/SharedLinkAdminService";
import { getClientIp } from "../middleware/rateLimiter";
import { logger } from "../utils/logger";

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
  await logAccess(link.id, "page", getClientIp(req), String(req.headers["user-agent"] || ""));
  const conv = await loadSharedConversation(link);
  const base = `/compartilhado/${encodeURIComponent(token)}`;
  const html = renderSharedConversation(conv, {
    mediaUrl: (id, download) =>
      `${base}/midia/${encodeURIComponent(id)}${download ? "?download=1" : ""}`,
    zipUrl: `${base}/conversa.zip`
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

// "Baixar tudo (.zip)": conversa.html offline + midia/. Mesma validação de
// token da página (revogado/expirado: 410). Conta como acesso.
export const downloadZip = async (req: Request, res: Response): Promise<Response | void> => {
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
  await logAccess(link.id, "zip", getClientIp(req), String(req.headers["user-agent"] || ""));
  const conv = await loadSharedConversation(link);
  res.status(200);
  res.setHeader("Content-Type", "application/zip");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${zipFileNameFor(conv)}"`
  );
  try {
    await writeConversationZip(link, res, conv);
    res.end();
  } catch (err) {
    // sem token nem conteúdo no log
    logger.warn({ linkId: link.id, err: String((err as any)?.message || err) }, "shared-link zip falhou");
    if (!res.headersSent) return res.status(500).end();
    res.destroy();
  }
  return undefined;
};

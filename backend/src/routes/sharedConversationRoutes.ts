import express from "express";
import { sharedLinkLimiter } from "../middleware/rateLimiter";
import * as SharedConversationController from "../controllers/SharedConversationController";

// Rotas PÚBLICAS (fora do login) do link externo de conversa.
const sharedConversationRoutes = express.Router();

sharedConversationRoutes.get(
  "/compartilhado/:token",
  sharedLinkLimiter,
  SharedConversationController.publicHeaders,
  SharedConversationController.showPage
);
sharedConversationRoutes.get(
  "/compartilhado/:token/conversa.zip",
  sharedLinkLimiter,
  SharedConversationController.publicHeaders,
  SharedConversationController.downloadZip
);
sharedConversationRoutes.get(
  "/compartilhado/:token/midia/:messageId",
  sharedLinkLimiter,
  SharedConversationController.publicHeaders,
  SharedConversationController.showMedia
);

export default sharedConversationRoutes;

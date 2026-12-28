import { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";

import { isIpAllowed, normalizeRemoteIp, tokenMatches } from "./isMarcelaInternal";

// Porta das rotas /internal/painel/* (painel do Esfera, na mesma VPS).
// Sem PAINEL_TOKEN a rota fica desligada (503). O frontend/server.js já recusa esse
// caminho; aqui, todo pedido que passou por proxy (com cabeçalho de encaminhamento) também
// é recusado, porque pelo proxy o IP visto é 127.0.0.1 e a trava de IP não protegeria.

const CABECALHOS_DE_PROXY = [
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
  "cf-connecting-ip"
];

const recusar = (
  res: Response,
  status: number,
  codigo: string,
  erro: string
): void => {
  res.status(status).json({ ok: false, codigo, erro });
};

const isPainel = (req: Request, res: Response, next: NextFunction): void => {
  res.setHeader("Cache-Control", "no-store");
  const esperado = process.env.PAINEL_TOKEN || "";
  if (!esperado) {
    recusar(res, 503, "ERR_ROTA_DESLIGADA", "rota desligada");
    return;
  }
  const ip = normalizeRemoteIp(req.socket?.remoteAddress);
  // undefined = faixa padrão das rotas internas: 127.0.0.1 e 172.16.1.*
  if (
    !isIpAllowed(ip, undefined) ||
    CABECALHOS_DE_PROXY.some(c => req.headers[c] !== undefined)
  ) {
    recusar(res, 403, "ERR_ORIGEM_NAO_PERMITIDA", "origem não permitida");
    return;
  }
  if (!tokenMatches(req.headers["x-painel-token"], esperado)) {
    recusar(res, 401, "ERR_TOKEN_INVALIDO", "token inválido");
    return;
  }
  next();
};

// Cota só do painel: no limitador global ele dividiria a cota de 127.0.0.1 com os robôs.
export const painelLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) =>
    normalizeRemoteIp(req.socket?.remoteAddress) || "desconhecido",
  message: {
    ok: false,
    codigo: "ERR_MUITAS_REQUISICOES",
    erro: "muitas requisições"
  }
});

export default isPainel;

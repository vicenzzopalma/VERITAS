import rateLimit from "express-rate-limit";
import { Request } from "express";

/**
 * Obtém o IP real do cliente mesmo atrás do Cloudflare Edge Tunnel, Nginx ou proxies reversos.
 */
export const getClientIp = (req: Request): string => {
  const cfIp = req.headers["cf-connecting-ip"] as string;
  if (cfIp) return cfIp;

  const forwarded = req.headers["x-forwarded-for"] as string;
  if (forwarded) return forwarded.split(",")[0].trim();

  const realIp = req.headers["x-real-ip"] as string;
  if (realIp) return realIp;

  return req.ip || "127.0.0.1";
};

// Rate Limiter Global para a API: 600 requisições por minuto por IP real
export const globalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  // O painel do Esfera tem cota própria (middleware/isPainel.ts).
  skip: (req: Request) => req.path.startsWith("/internal/painel/"),
  keyGenerator: (req: Request) => getClientIp(req),
  message: {
    error: "Muitas requisições originadas deste IP. Por favor, tente novamente em instantes."
  }
});

// Rate Limiter Estrito Anti-Brute Force para Login: 30 tentativas falhas a cada 15 minutos por IP real
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req: Request) => getClientIp(req),
  message: {
    error: "Muitas tentativas de autenticação falhas. Por motivos de segurança, tente novamente em 15 minutos."
  }
});


// Link externo de conversa (público): 300 requisições por minuto por IP
// (a página puxa as mídias pelo mesmo caminho).
export const sharedLinkLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => getClientIp(req),
  message: { error: "Muitas requisições. Tente novamente em instantes." }
});

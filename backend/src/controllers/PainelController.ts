import { Request, Response } from "express";

import { conexoesPainel, envioLigado } from "../helpers/painelConexoes";
import { diarioPronto } from "../helpers/painelDiario";
import { RecusaPainel, validarPedido } from "../helpers/painelPedido";
import AcharArquivoPainelService from "../services/PainelServices/AcharArquivoPainelService";
import EnviarPainelService from "../services/PainelServices/EnviarPainelService";
import EstadoPainelService, {
  backendDesde
} from "../services/PainelServices/EstadoPainelService";
import ListarMensagensPainelService, {
  LIMITE_MAXIMO,
  LIMITE_PADRAO,
  ultimoCursor
} from "../services/PainelServices/ListarMensagensPainelService";
import { logger } from "../utils/logger";

// Rotas do painel do Esfera. Contrato: docs/painel-esfera.md.

const responder =
  (acao: (req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response): Promise<void> => {
    try {
      await acao(req, res);
    } catch (err) {
      if (err instanceof RecusaPainel) {
        res.status(err.status).json({
          ok: false,
          codigo: err.codigo,
          erro: err.message,
          ...err.extra
        });
        return;
      }
      logger.error({
        info: "painel: falha na rota",
        rota: req.path,
        err: String(err?.message || err).slice(0, 300)
      });
      res
        .status(500)
        .json({ ok: false, codigo: "ERR_INTERNO", erro: "falha interna" });
    }
  };

const exigirDiario = (): void => {
  if (!diarioPronto()) {
    throw new RecusaPainel(
      503,
      "ERR_DIARIO_INDISPONIVEL",
      "diário de mensagens indisponível"
    );
  }
};

const inteiro = (v: unknown): number =>
  typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : NaN;

export const mensagens = responder(async (req, res) => {
  const cursor = inteiro(req.query.cursor);
  if (Number.isNaN(cursor)) {
    throw new RecusaPainel(400, "ERR_CURSOR_INVALIDO", "cursor obrigatório");
  }
  const limite =
    req.query.limite === undefined ? LIMITE_PADRAO : inteiro(req.query.limite);
  if (!(limite >= 1 && limite <= LIMITE_MAXIMO)) {
    throw new RecusaPainel(
      400,
      "ERR_LIMITE_INVALIDO",
      `limite de 1 a ${LIMITE_MAXIMO}`
    );
  }
  if (!conexoesPainel().length) {
    res.json({ ok: true, cursor, tem_mais: false, mensagens: [] });
    return;
  }
  exigirDiario();
  if (cursor > (await ultimoCursor())) {
    // Só acontece com banco restaurado de cópia: seguir calado esconderia mensagens.
    throw new RecusaPainel(
      409,
      "ERR_CURSOR_ADIANTADO",
      "cursor maior que o último cursor"
    );
  }
  res.json({ ok: true, ...(await ListarMensagensPainelService(cursor, limite)) });
});

export const arquivo = responder(async (req, res) => {
  const achado = await AcharArquivoPainelService(req.params.id);
  if (!achado) {
    throw new RecusaPainel(
      404,
      "ERR_ARQUIVO_NAO_ENCONTRADO",
      "arquivo não encontrado"
    );
  }
  res.attachment(achado.nome);
  res.setHeader("Content-Type", achado.mimetype);
  res.setHeader("X-Content-Type-Options", "nosniff");
  await new Promise<void>((resolve, reject) => {
    res.sendFile(
      achado.caminho,
      { dotfiles: "allow", cacheControl: false },
      err => {
        // Cliente que desiste no meio do download não é falha.
        if (err && !res.headersSent) reject(err);
        else resolve();
      }
    );
  });
});

export const estado = responder(async (_req, res) => {
  res.json({
    ok: true,
    agora: new Date().toISOString(),
    backend_desde: backendDesde(),
    envio_ligado: envioLigado(),
    conexoes: await EstadoPainelService()
  });
});

export const enviar = responder(async (req, res) => {
  if (!envioLigado()) {
    throw new RecusaPainel(403, "ERR_ENVIO_DESLIGADO", "envio desligado");
  }
  const pedido = validarPedido(req.body || {}, conexoesPainel());
  exigirDiario();
  res.json({ ok: true, ...(await EnviarPainelService(pedido)) });
});

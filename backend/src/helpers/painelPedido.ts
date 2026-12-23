import crypto from "crypto";
import { AnyMessageContent } from "whaileys";

// Validação do pedido de envio do painel do Esfera.

export interface PedidoEnvio {
  chave?: string;
  whatsappId?: number;
  numero_esperado?: string;
  telefone?: string;
  lid?: string;
  autor?: string;
  cursor_visto?: number;
  tipo?: string;
  texto?: string;
  base64?: string;
  mimetype?: string;
  nome_arquivo?: string;
  voz?: boolean;
}

export class RecusaPainel extends Error {
  constructor(
    public status: number,
    public codigo: string,
    message: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export interface EnvioValidado {
  chave: string;
  resumo: string;
  whatsappId: number;
  numeroEsperado: string;
  jid: string;
  autor: string;
  cursorVisto: number;
  tipo: string;
  conteudo: AnyMessageContent;
}

const MAX_TEXTO = 3500;
const MAX_LEGENDA = 1000;
// O corpo JSON aceita 10 MB (app.ts); em base64 isso dá pouco mais de 7 MB de arquivo.
export const MAX_ARQUIVO_BYTES = 7 * 1024 * 1024;

const MIMETYPES: Record<string, string[]> = {
  documento: [
    "application/pdf",
    "image/jpeg",
    "image/png",
    "text/plain",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ],
  imagem: ["image/jpeg", "image/png", "image/webp"],
  video: ["video/mp4", "video/3gpp"],
  audio: ["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr"]
};
const EXTENSOES_DOCUMENTO =
  /^[^\\/\u0000-\u001f\u007f]{1,190}\.(pdf|jpe?g|png|txt|docx?|xlsx?)$/i;
const PARAMETROS_MIMETYPE = /^(\s*;\s*[a-z0-9_.+-]+=[a-z0-9_.+-]+)*$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const invalido = (codigo: string, erro: string, status = 400): RecusaPainel =>
  new RecusaPainel(status, codigo, erro);

const lerTexto = (v: unknown, max: number, obrigatorio: boolean): string => {
  const texto = typeof v === "string" && v.trim() ? v : "";
  const errado = v !== undefined && v !== null && typeof v !== "string";
  if (errado || texto.length > max || (obrigatorio && !texto)) {
    throw invalido("ERR_TEXTO_INVALIDO", "texto inválido");
  }
  return texto;
};

const montarConteudo = (p: PedidoEnvio, tipo: string): AnyMessageContent => {
  if (tipo === "texto") return { text: lerTexto(p.texto, MAX_TEXTO, true) };
  if (!Object.prototype.hasOwnProperty.call(MIMETYPES, tipo)) {
    throw invalido(
      "ERR_TIPO_INVALIDO",
      "tipo deve ser texto, documento, imagem, video ou audio"
    );
  }

  const b64 = typeof p.base64 === "string" ? p.base64 : "";
  if (b64.length > Math.ceil(MAX_ARQUIVO_BYTES / 3) * 4) {
    throw invalido("ERR_ARQUIVO_GRANDE", "arquivo acima de 7 MB", 413);
  }
  if (!b64 || b64.length % 4 !== 0 || !BASE64.test(b64)) {
    throw invalido("ERR_ARQUIVO_INVALIDO", "base64 inválido");
  }
  const mimetype = typeof p.mimetype === "string" ? p.mimetype.trim() : "";
  const base = mimetype.split(";")[0].trim().toLowerCase();
  if (
    mimetype.length > 100 ||
    !MIMETYPES[tipo].includes(base) ||
    !PARAMETROS_MIMETYPE.test(mimetype.slice(mimetype.split(";")[0].length))
  ) {
    throw invalido("ERR_MIMETYPE_INVALIDO", "mimetype não aceito para o tipo");
  }

  const dados = Buffer.from(b64, "base64");
  if (tipo === "audio") {
    // Áudio não tem legenda no WhatsApp: recusar é melhor que perder o texto calado.
    if (lerTexto(p.texto, MAX_LEGENDA, false)) {
      throw invalido("ERR_TEXTO_INVALIDO", "áudio não aceita texto");
    }
    return { audio: dados, mimetype, ptt: p.voz === true };
  }
  const caption = lerTexto(p.texto, MAX_LEGENDA, false) || undefined;
  if (tipo === "imagem") return { image: dados, mimetype, caption };
  if (tipo === "video") return { video: dados, mimetype, caption };

  const fileName =
    typeof p.nome_arquivo === "string" ? p.nome_arquivo.trim() : "";
  if (!EXTENSOES_DOCUMENTO.test(fileName)) {
    throw invalido("ERR_NOME_ARQUIVO_INVALIDO", "nome_arquivo inválido");
  }
  return { document: dados, mimetype, fileName, caption };
};

const lerDestino = (p: PedidoEnvio): string => {
  const temTelefone = p.telefone !== undefined && p.telefone !== null;
  const temLid = p.lid !== undefined && p.lid !== null;
  if (temTelefone !== temLid) {
    if (typeof p.telefone === "string" && /^\d{12,13}$/.test(p.telefone)) {
      return `${p.telefone}@s.whatsapp.net`;
    }
    if (typeof p.lid === "string" && /^\d{14,20}$/.test(p.lid)) {
      return `${p.lid}@lid`;
    }
  }
  throw invalido(
    "ERR_DESTINO_INVALIDO",
    "informe telefone (12 ou 13 dígitos) ou lid (14 a 20 dígitos), um dos dois"
  );
};

export const validarPedido = (
  p: PedidoEnvio,
  conexoes: number[]
): EnvioValidado => {
  const whatsappId = p.whatsappId as number;
  if (!conexoes.includes(whatsappId)) {
    throw invalido("ERR_CONEXAO_NAO_LIBERADA", "conexão não liberada", 403);
  }
  if (typeof p.chave !== "string" || !/^[A-Za-z0-9_-]{16,100}$/.test(p.chave)) {
    throw invalido("ERR_CHAVE_INVALIDA", "chave deve ter 16 a 100 letras ou números");
  }
  const numeroEsperado = p.numero_esperado as string;
  if (typeof numeroEsperado !== "string" || !/^\d{12,13}$/.test(numeroEsperado)) {
    throw invalido(
      "ERR_NUMERO_ESPERADO_INVALIDO",
      "numero_esperado obrigatório, com 12 ou 13 dígitos"
    );
  }
  const autor = typeof p.autor === "string" ? p.autor.trim() : "";
  if (!autor || autor.length > 100) {
    throw invalido("ERR_AUTOR_INVALIDO", "autor obrigatório, até 100 letras");
  }
  const cursorVisto = p.cursor_visto as number;
  if (!Number.isSafeInteger(cursorVisto) || cursorVisto < 0) {
    throw invalido("ERR_CURSOR_INVALIDO", "cursor_visto obrigatório");
  }
  const jid = lerDestino(p);
  const tipo = String(p.tipo);
  const conteudo = montarConteudo(p, tipo);
  // cursor_visto e numero_esperado são travas, não conteúdo, e ficam fora: depois de uma recusa, o operador confirma com a mesma chave.
  const resumo = crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        whatsappId,
        jid,
        autor,
        tipo,
        p.texto || "",
        p.mimetype || "",
        p.nome_arquivo || "",
        p.voz === true,
        p.base64 || ""
      ])
    )
    .digest("hex");
  return {
    chave: p.chave,
    resumo,
    whatsappId,
    numeroEsperado,
    jid,
    autor,
    cursorVisto,
    tipo,
    conteudo
  };
};

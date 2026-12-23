import PainelConexao from "../models/PainelConexao";
import { logger } from "../utils/logger";
import { conexoesPainel } from "./painelConexoes";
import { EstadoSessao, estadoDoUpdate } from "./retornoIaSessao";

// Queda e volta das conexões do painel do Esfera. No-op com PAINEL_CONEXOES vazia.

const abertas = new Set<number>();
let fila: Promise<void> = Promise.resolve();

// Socket autenticado e aberto neste processo.
export const sessaoAberta = (whatsappId: number): boolean =>
  abertas.has(whatsappId);

const gravar = async (
  whatsappId: number,
  estado: EstadoSessao,
  codigo: number | null,
  em: Date
): Promise<void> => {
  const linha =
    (await PainelConexao.findByPk(whatsappId)) ||
    PainelConexao.build({ whatsappId, aberta: false });
  if (estado === "open") {
    linha.aberta = true;
    linha.voltouEm = em;
  } else {
    // Tentativas de reconexão também fecham: a hora da queda é a do primeiro fechamento,
    // e o código é o mais recente (um 428 pode virar 401).
    if (linha.aberta || !linha.caiuEm) linha.caiuEm = em;
    linha.aberta = false;
    if (codigo !== null) linha.codigoQueda = codigo;
  }
  await linha.save();
};

// Nunca lança nem segura o fluxo da conexão. A promessa devolvida serve aos testes.
export const registrarSessaoPainel = (
  whatsappId: number,
  update: any,
  em: Date = new Date()
): Promise<void> => {
  const estado = estadoDoUpdate(update);
  if (!estado || !conexoesPainel().includes(whatsappId)) return fila;
  if (estado === "open") abertas.add(whatsappId);
  else abertas.delete(whatsappId);
  if (estado !== "open" && estado !== "close") return fila;
  const codigo = Number(update?.lastDisconnect?.error?.output?.statusCode);
  fila = fila
    .then(() =>
      gravar(whatsappId, estado, Number.isFinite(codigo) ? codigo : null, em)
    )
    .catch(err => {
      logger.warn({
        info: "painel: estado da conexão não foi gravado",
        whatsappId,
        err: String(err?.message || err).slice(0, 300)
      });
    });
  return fila;
};

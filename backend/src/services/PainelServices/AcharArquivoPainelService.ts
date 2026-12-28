import Message from "../../models/Message";
import Ticket from "../../models/Ticket";
import { isMessageHidden } from "../../helpers/hiddenMessages";
import { conexoesPainel } from "../../helpers/painelConexoes";
import {
  detectRealMimeType,
  findPhysicalFile
} from "../../utils/publicMediaHandler";
import {
  arquivoGravado,
  nomeDeExibicao
} from "./ListarMensagensPainelService";

export interface ArquivoPainel {
  caminho: string;
  mimetype: string;
  nome: string;
}

// null = não existe, não tem arquivo ou é de conexão fora da lista (sem dizer qual).
const AcharArquivoPainelService = async (
  mensagemId: string
): Promise<ArquivoPainel | null> => {
  const mensagem = await Message.findByPk(mensagemId, { include: [Ticket] });
  if (
    !mensagem?.ticket ||
    mensagem.ticket.isGroup ||
    !conexoesPainel().includes(mensagem.ticket.whatsappId) ||
    (await isMessageHidden(mensagemId))
  ) {
    return null;
  }
  const gravado = arquivoGravado(mensagem);
  const caminho = gravado && findPhysicalFile(gravado);
  if (!gravado || !caminho) return null;
  return {
    caminho,
    mimetype: detectRealMimeType(caminho),
    nome: nomeDeExibicao(gravado)
  };
};

export default AcharArquivoPainelService;

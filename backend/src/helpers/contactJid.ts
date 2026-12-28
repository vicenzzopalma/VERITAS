import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import { digitos, lidLimpo, lidValido } from "./lidConflitos";

interface ContatoEnvio {
  number?: string | null;
  lid?: string | null;
}

// Único ponto que decide o endereço de envio de um contato. Quem só tem LID é gravado com os
// dígitos do LID em `number`; mandar isso para @c.us (que vira @s.whatsapp.net) erra o
// destino. Telefone comum continua em @c.us, mesmo quando o contato também tem LID.
export const jidDoContato = (
  contato: ContatoEnvio,
  isGroup = false
): string => {
  const { number } = contato;
  if (isGroup) return `${number}@g.us`;

  const numero = digitos(number);
  // LID malformado (ex.: "telefone@s.whatsapp.net@lid") não conta: vale o telefone.
  const lid = lidValido(contato.lid);
  if (lid && (!numero || numero === lid)) return `${lid}@lid`;
  // Mesma regra do resto do sistema: 14 dígitos ou mais não é telefone.
  if (lidLimpo(numero)) return `${lid || numero}@lid`;
  return `${number}@c.us`;
};

interface AparelhoUsync {
  user: string;
  lid?: string;
  isLid?: boolean;
}

interface SocketEnvio {
  // `lid` existe em creds.me, mas não no tipo Contact do whaileys.
  user?: { id: string };
  getUSyncDevices: (
    jids: string[],
    useCache: boolean,
    ignoreZeroDevices: boolean
  ) => Promise<unknown[]>;
}

const recusar = (codigo: string, aparelhos: number): never => {
  // Quem chama troca o erro por ERR_SENDING_WAPP_MSG: o motivo fica só aqui, sem o LID.
  logger.warn({ info: "envio para @lid recusado", codigo, aparelhos });
  throw new AppError(codigo);
};

// Preparo do envio para @lid. O relayMessage do whaileys 6.5.1 só cifra para endereços LID
// se TODOS os aparelhos voltarem com LID na consulta, inclusive os da própria conta; senão
// cifra para "<LID>@s.whatsapp.net", que não existe. E sem aparelho do contato manda só a
// cópia para nós mesmos. Nos dois casos a mensagem pareceria enviada.
// A consulta é a mesma que o relayMessage faz em seguida. Vai sem cache para a lista valer
// pelos próximos 5 minutos (cobre o upload da mídia); o cache guarda a própria referência
// (useClones: false), então completar o LID dos nossos aparelhos aqui vale para ele.
export const conferirEnvioLid = async (
  wbot: SocketEnvio,
  jid: string
): Promise<void> => {
  if (!jid.endsWith("@lid")) return;
  const eu = wbot.user as { id: string; lid?: string } | undefined;
  const aparelhos = (await wbot.getUSyncDevices(
    [eu?.id || "", jid],
    false,
    false
  )) as AparelhoUsync[];
  if (!aparelhos.some(a => a.user === digitos(jid))) {
    recusar("ERR_LID_SEM_APARELHO", aparelhos.length);
  }
  const meuLid = lidValido(eu?.lid);
  if (meuLid) {
    aparelhos
      .filter(a => !a.isLid && a.user === digitos(eu?.id))
      .forEach(a => Object.assign(a, { lid: meuLid, isLid: true }));
  }
  if (!aparelhos.every(a => a.isLid)) {
    recusar("ERR_LID_NAO_SUPORTADO", aparelhos.length);
  }
};

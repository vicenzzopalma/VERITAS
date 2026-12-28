import { digitos, lidLimpo } from "./lidConflitos";

interface ContatoEnvio {
  number?: string | null;
  lid?: string | null;
}

// Endereço de envio do contato. Quem só tem LID é gravado com os dígitos do LID em
// `number`; mandar isso para @c.us (que vira @s.whatsapp.net) erra o destino.
// Telefone comum continua em @c.us, mesmo quando o contato também tem LID.
export const jidDoContato = (
  contato: ContatoEnvio,
  isGroup = false
): string => {
  const { number } = contato;
  if (isGroup) return `${number}@g.us`;

  const numero = digitos(number);
  const lid = digitos(contato.lid);
  if (lid && (!numero || numero === lid)) return `${lid}@lid`;
  // Mesma regra do resto do sistema: 14 dígitos ou mais não é telefone.
  if (lidLimpo(numero)) return `${lid || numero}@lid`;
  return `${number}@c.us`;
};

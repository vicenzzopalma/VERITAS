import Contact from "../models/Contact";
import { digitos, lidLimpo } from "./lidConflitos";

// O WhatsApp não verifica LID pela consulta de número (onWhatsApp só aceita telefone). LID
// que já é de um contato nosso vale como verificado; LID desconhecido segue para a consulta
// e é recusado, como antes. Só com 14 dígitos ou mais: menor que isso pode ser telefone.
export const lidConhecido = async (number?: string | null): Promise<boolean> => {
  if (!lidLimpo(number)) return false;
  const contato = await Contact.findOne({
    where: { number: digitos(number), isGroup: false },
    attributes: ["id"]
  });
  return Boolean(contato);
};

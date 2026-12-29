import GetDefaultWhatsApp from "../../helpers/GetDefaultWhatsApp";
import { lidConhecido } from "../../helpers/lidConhecido";
import { whatsappProvider } from "../../providers/WhatsApp";

const CheckContactNumber = async (number: string): Promise<string> => {
  if (await lidConhecido(number)) return number;

  const defaultWhatsapp = await GetDefaultWhatsApp();

  const validNumber = await whatsappProvider.checkNumber(
    defaultWhatsapp.id,
    number
  );
  return validNumber;
};

export default CheckContactNumber;

import AppError from "../../errors/AppError";
import GetDefaultWhatsApp from "../../helpers/GetDefaultWhatsApp";
import { lidConhecido } from "../../helpers/lidConhecido";
import { whatsappProvider } from "../../providers/WhatsApp";

const CheckIsValidContact = async (number: string): Promise<void> => {
  if (await lidConhecido(number)) return;

  const defaultWhatsapp = await GetDefaultWhatsApp();

  try {
    const isValidNumber = await whatsappProvider.checkNumber(
      defaultWhatsapp.id,
      number
    );
    if (!isValidNumber) {
      throw new AppError("invalidNumber");
    }
  } catch (err) {
    if (err.message === "invalidNumber") {
      throw new AppError("ERR_WAPP_INVALID_CONTACT");
    }
    throw new AppError("ERR_WAPP_CHECK_CONTACT");
  }
};

export default CheckIsValidContact;

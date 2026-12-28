import GetDefaultWhatsApp from "../../helpers/GetDefaultWhatsApp";
import { lidLimpo } from "../../helpers/lidConflitos";
import { whatsappProvider } from "../../providers/WhatsApp";

const GetProfilePicUrl = async (number: string): Promise<string> => {
  const defaultWhatsapp = await GetDefaultWhatsApp();

  const lid = lidLimpo(number);
  const profilePicUrl = await whatsappProvider.getProfilePicUrl(
    defaultWhatsapp.id,
    lid ? `${lid}@lid` : number
  );

  return profilePicUrl;
};

export default GetProfilePicUrl;

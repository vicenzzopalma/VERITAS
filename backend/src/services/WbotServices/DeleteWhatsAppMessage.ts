import AppError from "../../errors/AppError";
import Message from "../../models/Message";
import Ticket from "../../models/Ticket";
import { whatsappProvider } from "../../providers/WhatsApp";
import { jidDoContato } from "../../helpers/contactJid";

const DeleteWhatsAppMessage = async (messageId: string): Promise<Message> => {
  const message = await Message.findByPk(messageId, {
    include: [
      {
        model: Ticket,
        as: "ticket",
        include: ["contact"]
      }
    ]
  });

  if (!message) {
    throw new AppError("No message found with this ID.");
  }

  const { ticket } = message;

  const chatId = jidDoContato(ticket.contact, ticket.isGroup);

  const rawMessageId = message.id.includes("_")
    ? message.id.split("_").slice(1).join("_")
    : message.id;

  await whatsappProvider.deleteMessage(
    ticket.whatsappId,
    chatId,
    rawMessageId,
    message.fromMe
  );

  await message.update({ isDeleted: true });

  return message;
};

export default DeleteWhatsAppMessage;

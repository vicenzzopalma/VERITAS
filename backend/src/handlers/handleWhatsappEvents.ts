import { join } from "path";
import { promisify } from "util";
import { writeFile } from "fs";
import * as Sentry from "@sentry/node";
import { Op } from "sequelize";

import { getIO } from "../libs/socket";
import { logger } from "../utils/logger";
import { debounce } from "../helpers/Debounce";
import { jidDoContato } from "../helpers/contactJid";
import { DadosInterativos } from "../helpers/mensagemInterativa";
import formatBody from "../helpers/Mustache";

import Contact from "../models/Contact";
import Ticket from "../models/Ticket";
import Message from "../models/Message";

import CreateMessageService from "../services/MessageServices/CreateMessageService";
import SaveMessageInteractionService from "../services/MessageServices/SaveMessageInteractionService";
import CreateOrUpdateContactService from "../services/ContactServices/CreateOrUpdateContactService";
import FindOrCreateTicketService from "../services/TicketServices/FindOrCreateTicketService";
import ShowWhatsAppService from "../services/WhatsappService/ShowWhatsAppService";
import UpdateTicketService from "../services/TicketServices/UpdateTicketService";
import CreateContactService from "../services/ContactServices/CreateContactService";

import { whatsappProvider } from "../providers/WhatsApp/whatsappProvider";
import { MessageType, MessageAck } from "../providers/WhatsApp/types";

const writeFileAsync = promisify(writeFile);

export interface ContactPayload {
  name: string;
  number: string;
  lid?: string;
  profilePicUrl?: string;
  isGroup: boolean;
}

export interface MessagePayload {
  id: string;
  body: string;
  fromMe: boolean;
  hasMedia: boolean;
  type: MessageType;
  timestamp: number;
  from: string;
  to: string;
  hasQuotedMsg?: boolean;
  quotedMsgId?: string;
  mediaUrl?: string;
  mediaType?: string;
  ack?: MessageAck;
  interativo?: DadosInterativos;
}

export interface MediaPayload {
  filename: string;
  mimetype: string;
  data: string;
}

export interface WhatsappContextPayload {
  whatsappId: number;
  unreadMessages: number;
  groupContact?: ContactPayload;
}

const makeRandomId = (length: number): string => {
  let result = "";
  const characters =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const charactersLength = characters.length;
  let counter = 0;
  while (counter < length) {
    result += characters.charAt(Math.floor(Math.random() * charactersLength));
    counter += 1;
  }
  return result;
};

const processLocationMessage = (
  messagePayload: MessagePayload
): MessagePayload => {
  if (messagePayload.type !== "location") return messagePayload;

  return messagePayload;
};

export const saveMediaFile = async (mediaPayload: MediaPayload): Promise<string> => {
  const randomId = makeRandomId(5);
  const { filename: originalFilename, mimetype } = mediaPayload;

  const mimeExtMap: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpeg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
    "audio/mpeg": "mp3",
    "video/mp4": "mp4"
  };
  const cleanMime = (mimetype || "").split(";")[0].trim().toLowerCase();
  let defaultExt = mimeExtMap[cleanMime] || cleanMime.split("/")[1] || "bin";
  if (defaultExt === "vnd.openxmlformats-officedocument.wordprocessingml.document") defaultExt = "docx";
  if (defaultExt === "vnd.openxmlformats-officedocument.spreadsheetml.sheet") defaultExt = "xlsx";

  let filename: string;
  if (!originalFilename) {
    filename = `${randomId}-${Date.now()}.${defaultExt}`;
  } else {
    const cleanOriginal = originalFilename.replace(/^[\s.]+/, "").trim();
    const dotIndex = cleanOriginal.lastIndexOf(".");
    if (dotIndex > 0) {
      const baseName = cleanOriginal.substring(0, dotIndex).replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 50) || "doc";
      const ext = cleanOriginal.substring(dotIndex + 1).toLowerCase() || defaultExt;
      filename = `${baseName}.${randomId}.${ext}`;
    } else {
      const baseName = cleanOriginal.replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 50) || "comprovante";
      filename = `${baseName}.${randomId}.${defaultExt}`;
    }
  }

  if (filename.startsWith(".")) {
    filename = `media_${filename.replace(/^\.+/, "")}`;
  }

  try {
    await writeFileAsync(
      join(__dirname, "..", "..", "public", filename),
      mediaPayload.data,
      "base64"
    );
  } catch (err) {
    Sentry.captureException(err);
    logger.error(err);
  }

  return filename;
};

const processVcardMessage = async (
  messagePayload: MessagePayload
): Promise<void> => {
  if (messagePayload.type !== "vcard") return;

  try {
    const array = messagePayload.body.split("\n");
    const phoneNumbers: Array<{ number: string }> = [];
    let contactName = "";

    array.forEach(line => {
      const values = line.split(":");
      values.forEach((value, index) => {
        if (value.indexOf("+") !== -1) {
          phoneNumbers.push({ number: value });
        }
        if (value.indexOf("FN") !== -1 && values[index + 1]) {
          contactName = values[index + 1];
        }
      });
    });

    await Promise.all(
      phoneNumbers.map(({ number }) =>
        CreateContactService({
          name: contactName,
          number: number.replace(/\D/g, "")
        })
      )
    );
  } catch (error) {
    logger.error("Error processing vcard message:", error);
  }
};

const handleQueueLogic = async (
  whatsappId: number,
  messageBody: string,
  ticket: Ticket,
  contactPayload: ContactPayload
): Promise<void> => {
  const { queues, greetingMessage } = await ShowWhatsAppService(whatsappId);

  if (queues.length === 1) {
    await UpdateTicketService({
      ticketData: { queueId: queues[0].id },
      ticketId: ticket.id
    });
    return;
  }

  const selectedOption = messageBody;
  const choosenQueue = queues[+selectedOption - 1];

  if (choosenQueue) {
    await UpdateTicketService({
      ticketData: { queueId: choosenQueue.id },
      ticketId: ticket.id
    });

    const body = formatBody(
      `\u200e${choosenQueue.greetingMessage}`,
      contactPayload as any
    );

    try {
      await whatsappProvider.sendMessage(
        whatsappId,
        jidDoContato(contactPayload),
        body
      );
    } catch (error) {
      logger.error("Error sending queue greeting message:", error);
    }
  } else {
    let options = "";
    queues.forEach((queue, index) => {
      options += `*${index + 1}* - ${queue.name}\n`;
    });

    const body = formatBody(
      `\u200e${greetingMessage}\n${options}`,
      contactPayload as any
    );

    const debouncedSentMessage = debounce(
      async () => {
        try {
          await whatsappProvider.sendMessage(
            whatsappId,
            jidDoContato(contactPayload),
            body
          );
        } catch (error) {
          logger.error("Error sending queue options message:", error);
        }
      },
      3000,
      ticket.id
    );

    debouncedSentMessage();
  }
};

export const handleMessage = async (
  messagePayload: MessagePayload,
  contactPayload: ContactPayload,
  contextPayload: WhatsappContextPayload,
  mediaPayload?: MediaPayload,
  isHistoricalSync: boolean = false,
  timestamp?: Date
): Promise<void> => {
  try {
    // REGRA CRÍTICA: MENSAGENS DE GRUPOS NÃO DEVEM SER ARMAZENADAS NO CRM
    if (
      contactPayload.isGroup ||
      Boolean(contextPayload.groupContact) ||
      contactPayload.number?.includes("@g.us") ||
      messagePayload.from?.includes("@g.us") ||
      messagePayload.to?.includes("@g.us")
    ) {
      return;
    }

    const processedMessage = processLocationMessage(messagePayload);

    const contact = await CreateOrUpdateContactService({
      name: contactPayload.name,
      number: contactPayload.number,
      lid: contactPayload.lid,
      profilePicUrl: contactPayload.profilePicUrl,
      isGroup: contactPayload.isGroup
    });

    let groupContact: Contact | undefined;
    if (contextPayload.groupContact) {
      groupContact = await CreateOrUpdateContactService({
        name: contextPayload.groupContact.name,
        number: contextPayload.groupContact.number,
        lid: contextPayload.groupContact.lid,
        profilePicUrl: contextPayload.groupContact.profilePicUrl,
        isGroup: contextPayload.groupContact.isGroup
      });
    }

    const whatsapp = await ShowWhatsAppService(contextPayload.whatsappId);
    if (
      !isHistoricalSync &&
      contextPayload.unreadMessages === 0 &&
      whatsapp.farewellMessage &&
      formatBody(whatsapp.farewellMessage, contact) === processedMessage.body
    ) {
      return;
    }

    const ticket = await FindOrCreateTicketService(
      contact,
      contextPayload.whatsappId,
      contextPayload.unreadMessages,
      groupContact
    );

    const messageData: any = {
      id: processedMessage.id,
      ticketId: ticket.id,
      contactId: processedMessage.fromMe ? undefined : contact.id,
      body: processedMessage.body,
      fromMe: processedMessage.fromMe,
      read: processedMessage.fromMe,
      mediaType: processedMessage.type,
      quotedMsgId: processedMessage.quotedMsgId,
      ack: processedMessage.ack !== undefined ? processedMessage.ack : 0,
      createdAt: timestamp || new Date(),
      updatedAt: timestamp || new Date()
    };

    if (mediaPayload && processedMessage.hasMedia) {
      const filename = await saveMediaFile(mediaPayload);
      messageData.mediaUrl = filename;
      messageData.body = processedMessage.body || filename;

      const mimeLower = (mediaPayload.mimetype || "").toLowerCase();
      if (mimeLower.includes("image")) {
        messageData.mediaType = "image";
      } else if (mimeLower.includes("audio") || mimeLower.includes("ogg")) {
        messageData.mediaType = "audio";
      } else if (mimeLower.includes("video")) {
        messageData.mediaType = "video";
      } else if (
        mimeLower.includes("pdf") ||
        mimeLower.includes("document") ||
        mimeLower.includes("application") ||
        mimeLower.includes("sheet") ||
        mimeLower.includes("excel")
      ) {
        messageData.mediaType = "document";
      } else {
        const [mediaType] = mediaPayload.mimetype.split("/");
        messageData.mediaType = mediaType;
      }
    }

    let lastMessageText = "";
    if (processedMessage.type === "location") {
      lastMessageText = processedMessage.body.includes("Localization")
        ? processedMessage.body
        : "Localization";
    } else {
      lastMessageText = processedMessage.body || mediaPayload?.filename || "";
    }

    if (!isHistoricalSync) {
      await ticket.update({ lastMessage: lastMessageText });
    }

    const savedMessage = await CreateMessageService({ messageData });
    await SaveMessageInteractionService(
      savedMessage.id,
      ticket.id,
      processedMessage.interativo
    );

    await processVcardMessage(processedMessage);

    if (
      !isHistoricalSync &&
      !ticket.queue &&
      !contextPayload.groupContact &&
      !processedMessage.fromMe &&
      !ticket.userId &&
      whatsapp.queues.length >= 1
    ) {
      await handleQueueLogic(
        contextPayload.whatsappId,
        processedMessage.body,
        ticket,
        contactPayload
      );
    }
  } catch (err) {
    Sentry.captureException(err);
    logger.error({
      info: "Error handling message",
      err,
      messagePayload,
      contactPayload,
      contextPayload,
      mediaPayload
    });
  }
};

// O WhatsApp aceita o envio e pode recusar depois, no ack (400, 463, 479...). A recusa fica
// em Messages.ack como o código negativo (-463), sem coluna nova. O eco da mensagem pode
// ainda não ter sido gravado: tenta de novo algumas vezes. Nunca reenvia: no 463 cada
// tentativa conta como conversa nova e piora a restrição da conta.
export const handleMessageSendError = async (
  messageId: string,
  codigo: string | number | undefined,
  whatsappId: number,
  esperas: number[] = [500, 3000, 10000]
): Promise<boolean> => {
  const ack = -(Math.abs(Number(codigo)) || 1);
  try {
    for (const espera of esperas) {
      await new Promise(r => setTimeout(r, espera));
      const mensagens = await Message.findAll({
        where: { id: { [Op.in]: [messageId, `${whatsappId}_${messageId}`] } },
        include: [
          "contact",
          { model: Message, as: "quotedMsg", include: ["contact"] }
        ]
      });
      // Entregue ou lida (3 ou mais) não volta atrás.
      const recusadas = mensagens.filter(m => m.fromMe && m.ack < 3);
      for (const message of recusadas) {
        await message.update({ ack });
        getIO()
          .to(message.ticketId.toString())
          .emit("appMessage", { action: "update", message });
      }
      if (mensagens.length > 0) return recusadas.length > 0;
    }
  } catch (err) {
    Sentry.captureException(err);
    logger.error(`Error handling message send error: ${err}`);
  }
  return false;
};

export const handleMessageAck = async (
  messageId: string,
  ack: MessageAck,
  whatsappId?: number
): Promise<void> => {
  await new Promise(r => setTimeout(r, 500));

  const io = getIO();

  try {
    const candidateIds = [messageId];
    if (whatsappId) {
      candidateIds.push(`${whatsappId}_${messageId}`);
    }

    const messagesToUpdate = await Message.findAll({
      where: {
        id: {
          [Op.in]: candidateIds
        }
      },
      include: [
        "contact",
        {
          model: Message,
          as: "quotedMsg",
          include: ["contact"]
        }
      ]
    });

    for (const messageToUpdate of messagesToUpdate) {
      await messageToUpdate.update({ ack });

      io.to(messageToUpdate.ticketId.toString()).emit("appMessage", {
        action: "update",
        message: messageToUpdate
      });
    }
  } catch (err) {
    Sentry.captureException(err);
    logger.error(`Error handling message ack: ${err}`);
  }
};

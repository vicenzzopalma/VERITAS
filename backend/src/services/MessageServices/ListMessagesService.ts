import AppError from "../../errors/AppError";
import Message from "../../models/Message";
import Ticket from "../../models/Ticket";
import ShowTicketService from "../TicketServices/ShowTicketService";
import { notHiddenMessageId } from "../../helpers/hiddenMessages";

interface Request {
  ticketId: string;
  pageNumber?: string;
  userId?: string | number;
}

interface Response {
  messages: Message[];
  ticket: Ticket;
  count: number;
  hasMore: boolean;
}

const ListMessagesService = async ({
  pageNumber = "1",
  ticketId,
  userId
}: Request): Promise<Response> => {
  const ticket = await ShowTicketService(ticketId, userId);

  if (!ticket) {
    throw new AppError("ERR_NO_TICKET_FOUND", 404);
  }

  // await setMessagesAsRead(ticket);
  const limit = 20;
  const offset = limit * (+pageNumber - 1);

  const { count, rows: messages } = await Message.findAndCountAll({
    where: { ticketId, id: notHiddenMessageId() },
    limit,
    include: [
      "contact",
      {
        model: Message,
        as: "quotedMsg",
        where: { id: notHiddenMessageId() },
        required: false,
        include: ["contact"]
      }
    ],
    offset,
    order: [["createdAt", "DESC"]]
  });

  const hasMore = count > offset + messages.length;

  return {
    messages: messages.reverse(),
    ticket,
    count,
    hasMore
  };
};

export default ListMessagesService;

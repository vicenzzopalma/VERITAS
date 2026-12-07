import { Op, fn, where, col, Filterable, Includeable } from "sequelize";
import { startOfDay, endOfDay, parseISO } from "date-fns";

import Ticket from "../../models/Ticket";
import Contact from "../../models/Contact";
import Message from "../../models/Message";
import Queue from "../../models/Queue";
import User from "../../models/User";
import ShowUserService from "../UserServices/ShowUserService";
import Whatsapp from "../../models/Whatsapp";
import { getPhoneSearchVariants } from "../../helpers/phoneSearchHelper";
import { getLegacySearchTerms as getSearchTerms } from "../../helpers/searchTermHelper";
import { getOperationalTicketSectorFilter } from "./TicketAccessPolicy";
import { notHiddenMessageId } from "../../helpers/hiddenMessages";

interface Request {
  searchParam?: string;
  pageNumber?: string;
  status?: string;
  date?: string;
  showAll?: string;
  userId: string;
  withUnreadMessages?: string;
  queueIds: number[];
}

interface Response {
  tickets: Ticket[];
  count: number;
  hasMore: boolean;
}

const ListTicketsService = async ({
  searchParam = "",
  pageNumber = "1",
  queueIds,
  status,
  date,
  showAll,
  userId,
  withUnreadMessages
}: Request): Promise<Response> => {
  const user = await User.findByPk(userId);
  const isOperator = user?.profile === "operator" || Boolean(user?.whatsappId && !["admin", "admin_master", "admin_operational"].includes(user?.profile || ""));

  let whereCondition: Filterable["where"];

  if (isOperator) {
    whereCondition = {
      whatsappId: user?.whatsappId || -1
    };
  } else {
    whereCondition = {
      [Op.or]: [{ userId }, { status: "pending" }],
      queueId: { [Op.or]: [queueIds, null] }
    };

    if (showAll === "true") {
      whereCondition = { queueId: { [Op.or]: [queueIds, null] } };
    }
  }

  let includeCondition: Includeable[];

  includeCondition = [
    {
      model: Contact,
      as: "contact",
      attributes: ["id", "name", "number", "profilePicUrl"]
    },
    {
      model: Queue,
      as: "queue",
      attributes: ["id", "name", "color"]
    },
    {
      model: Whatsapp,
      as: "whatsapp",
      attributes: ["name", "sector"]
    }
  ];

  if (status) {
    whereCondition = {
      ...whereCondition,
      status
    };
  }


  if (searchParam) {
    const sanitizedSearchParam = searchParam.toLocaleLowerCase().trim();
    const searchTerms = getSearchTerms(searchParam);
    const phoneVariants = getPhoneSearchVariants(searchParam);

    const searchLikeConditions = searchTerms.length > 0
      ? searchTerms.map((term) => ({
          "$contact.name$": where(fn("LOWER", col("contact.name")), "LIKE", `%${term}%`)
        }))
      : [];

    const messageLikeConditions = searchTerms.length > 0
      ? searchTerms.map((term) => ({
          body: where(fn("LOWER", col("messages.body")), "LIKE", `%${term}%`)
        }))
      : [];

    if (searchTerms.length > 0) {
      includeCondition = [
        ...includeCondition,
        {
          model: Message,
          as: "messages",
          attributes: ["id", "body"],
          where: {
            [Op.or]: messageLikeConditions,
            id: notHiddenMessageId()
          },
          required: false,
          duplicating: false
        }
      ];
    }

    const orMatches: any[] = [];

    if (searchTerms.length > 0) {
      for (const term of searchTerms) {
        orMatches.push({
          "$contact.name$": where(fn("LOWER", col("contact.name")), "LIKE", `%${term}%`)
        });
        orMatches.push({
          lastMessage: where(fn("LOWER", col("lastMessage")), "LIKE", `%${term}%`)
        });
      }
    } else {
      orMatches.push({
        "$contact.name$": where(fn("LOWER", col("contact.name")), "LIKE", `%${sanitizedSearchParam}%`)
      });
      orMatches.push({
        lastMessage: where(fn("LOWER", col("lastMessage")), "LIKE", `%${sanitizedSearchParam}%`)
      });
    }

    for (const variant of phoneVariants) {
      orMatches.push({ "$contact.number$": { [Op.like]: `%${variant}%` } });
      orMatches.push({ "$contact.lid$": { [Op.like]: `%${variant}%` } });
    }

    if (/^\d+$/.test(sanitizedSearchParam)) {
      orMatches.push({ id: +sanitizedSearchParam });
    }

    whereCondition = {
      ...whereCondition,
      [Op.or]: orMatches
    };
  }

  if (date) {
    whereCondition = {
      createdAt: {
        [Op.between]: [+startOfDay(parseISO(date)), +endOfDay(parseISO(date))]
      }
    };
  }

  if (withUnreadMessages === "true") {
    if (isOperator) {
      whereCondition = {
        ...whereCondition,
        unreadMessages: { [Op.gt]: 0 }
      };
    } else {
      const userWithQueues = await ShowUserService(userId);
      const userQueueIds = (userWithQueues.queues || []).map((queue: any) => queue.id);

      whereCondition = {
        [Op.or]: [{ userId }, { status: "pending" }],
        ...(userQueueIds.length > 0
          ? { queueId: { [Op.or]: [userQueueIds, null] } }
          : {}),
        unreadMessages: { [Op.gt]: 0 }
      };
    }
  }

  const limit = 40;
  const offset = limit * (+pageNumber - 1);

  const allowedSectors = await getOperationalTicketSectorFilter(userId);
  if (allowedSectors !== null) {
    const allowedWhatsapps = await Whatsapp.findAll({
      attributes: ["id"],
      where: { sector: { [Op.in]: allowedSectors } }
    });
    const allowedWhatsappIds = allowedWhatsapps.map(w => w.id);
    whereCondition = {
      ...whereCondition,
      whatsappId: { [Op.in]: allowedWhatsappIds }
    };
  }

  const { count, rows: tickets } = await Ticket.findAndCountAll({
    where: whereCondition,
    include: includeCondition,
    distinct: true,
    limit,
    offset,
    order: [["updatedAt", "DESC"]]
  });

  const hasMore = count > offset + tickets.length;

  // Resolução assíncrona em background de contatos com LID (não bloqueia o retorno HTTP)
  setImmediate(async () => {
    for (const ticket of tickets) {
      if (!ticket.isGroup && ticket.contact) {
        const cleanNum = (ticket.contact.number || "").replace(/\D/g, "");
        if (cleanNum.length >= 14) {
          try {
            const { getSession } = require("../../providers/WhatsApp/Implementations/whaileys");
            const { resolveLidToPhoneNumber, resolveAndAutoMerge } = require("../WbotServices/LidResolutionService");
            const wbot = getSession(ticket.whatsappId);
            if (wbot) {
              const lid = ticket.contact.lid || `${cleanNum}@lid`;
              const resolved = await resolveLidToPhoneNumber(lid, wbot);
              if (resolved) {
                await resolveAndAutoMerge(lid, resolved);
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
    }
  });

  return {
    tickets,
    count,
    hasMore
  };
};

export default ListTicketsService;

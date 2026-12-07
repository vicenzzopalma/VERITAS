import Whatsapp from "../../models/Whatsapp";
import Ticket from "../../models/Ticket";
import Message from "../../models/Message";
import { Op } from "sequelize";
import sequelize from "../../database";
import { getSessionStatus } from "../../providers/WhatsApp/Implementations/whaileys";
import { notHiddenMessageSql } from "../../helpers/hiddenMessages";
import {
  getWhatsappAccessWhere,
  WhatsappAccessUser
} from "../WhatsappService/WhatsappAccessPolicy";

export interface AuditDeviceResponse {
  id: number;
  name: string;
  status: string;
  sector: string;
  number: string;
  isDefault: boolean;
  battery: string;
  plugged: boolean;
  totalMessages: number;
  totalChats: number;
  deletedMessages: number;
  mediaMessages: number;
  lastActivity: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface Request {
  user?: WhatsappAccessUser;
}

const ListAuditDevicesService = async ({ user }: Request = {}): Promise<AuditDeviceResponse[]> => {
  const whatsappWhere = getWhatsappAccessWhere(user);

  const whatsapps = await Whatsapp.findAll({
    where: whatsappWhere,
    order: [["name", "ASC"]]
  });

  const allowedIds = whatsapps.map((w) => w.id);
  if (allowedIds.length === 0) {
    return [];
  }

  const [stats]: any = await sequelize.query(`
    SELECT 
      t.whatsappId,
      count(DISTINCT t.id) as totalChats,
      count(m.id) as totalMessages,
      sum(case when m.isDeleted = 1 then 1 else 0 end) as deletedMessages,
      sum(case when m.mediaUrl IS NOT NULL then 1 else 0 end) as mediaMessages,
      max(m.createdAt) as lastActivity
    FROM Tickets t
    LEFT JOIN Messages m ON m.ticketId = t.id AND ${notHiddenMessageSql("m.id")}
    WHERE t.whatsappId IN (${allowedIds.join(",")})
    GROUP BY t.whatsappId;
  `);

  const statsMap = new Map<number, any>();
  if (Array.isArray(stats)) {
    for (const s of stats) {
      statsMap.set(Number(s.whatsappId), s);
    }
  }

  const enrichedDevices: AuditDeviceResponse[] = whatsapps.map((w) => {
    const s = statsMap.get(w.id);

    let liveStatus = w.status || "DISCONNECTED";
    const runtimeStatus = getSessionStatus(w.id);
    if (runtimeStatus) {
      liveStatus = runtimeStatus;
    }

    return {
      id: w.id,
      name: w.name || `WhatsApp ${w.id}`,
      status: liveStatus,
      sector: w.sector || "Junior",
      number: (w as any).number || "",
      isDefault: w.isDefault || false,
      battery: w.battery || "",
      plugged: w.plugged || false,
      totalMessages: s ? Number(s.totalMessages) : 0,
      totalChats: s ? Number(s.totalChats) : 0,
      deletedMessages: s ? Number(s.deletedMessages) : 0,
      mediaMessages: s ? Number(s.mediaMessages) : 0,
      lastActivity: s && s.lastActivity ? new Date(s.lastActivity) : null,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt
    };
  });

  return enrichedDevices;
};

export default ListAuditDevicesService;

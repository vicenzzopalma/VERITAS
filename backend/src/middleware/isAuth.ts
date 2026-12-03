import { verify } from "jsonwebtoken";
import { Request, Response, NextFunction } from "express";

import AppError from "../errors/AppError";
import authConfig from "../config/auth";
import User from "../models/User";
import UserSectorPermission from "../models/UserSectorPermission";
import {
  MASTER_ADMIN_EMAIL,
  MASTER_ADMIN_PROFILE,
  OPERATIONAL_ADMIN_PROFILE,
  normalizeConnectionSectors,
  isViewerProfile
} from "../services/WhatsappService/WhatsappAccessPolicy";
import { isViewerAllowedRequest } from "../helpers/viewerAccess";

interface TokenPayload {
  id: string;
  username: string;
  profile: string;
  iat: number;
  exp: number;
}

const isAuth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  let token = "";

  if (authHeader) {
    const [, rawToken] = authHeader.split(" ");
    token = rawToken;
  } else if (req.query && req.query.token) {
    token = String(req.query.token);
  } else if (req.cookies && (req.cookies.token || req.cookies.jwt)) {
    token = String(req.cookies.token || req.cookies.jwt);
  }

  if (!token) {
    throw new AppError("ERR_SESSION_EXPIRED", 401);
  }

  try {
    const decoded = verify(token, authConfig.secret);
    const { id, profile } = decoded as TokenPayload;
    const user = await User.findByPk(id, {
      attributes: ["id", "email", "profile", "canAccessConnections", "connectionSectors"]
    });

    if (!user) {
      throw new AppError("ERR_SESSION_EXPIRED", 401);
    }

    const email = String(user.email || "").toLowerCase().trim();
    const isMaster = email === MASTER_ADMIN_EMAIL;
    const userProfile = isMaster
      ? MASTER_ADMIN_PROFILE
      : (user.profile === "admin" ? OPERATIONAL_ADMIN_PROFILE : (user.profile || profile));

    const isManager = userProfile === "whatsapp_control" || userProfile === "whatsapp_control_high";

    let sectorPermissions: any[] = [];
    try {
      sectorPermissions = await UserSectorPermission.findAll({
        where: { userId: id },
        attributes: ["sector", "canView", "canConfigure"]
      });
    } catch (_err) {
      sectorPermissions = [];
    }

    req.user = {
      id,
      email,
      profile: userProfile,
      canAccessConnections: isManager ? true : Boolean(user.canAccessConnections),
      connectionSectors: normalizeConnectionSectors(user.connectionSectors),
      sectorPermissions: (sectorPermissions || []).map(p => ({
        sector: p.sector,
        canView: !!p.canView,
        canConfigure: !!p.canConfigure
      }))
    };
  } catch (err) {
    throw new AppError(
      "Invalid token. We'll try to assign a new one on next request",
      403
    );
  }

  // Perfil "Apenas visualização": bloqueia toda a API (só o logout passa).
  if (isViewerProfile(req.user?.profile) && !isViewerAllowedRequest(req.method, req.originalUrl)) {
    throw new AppError("ERR_NO_PERMISSION", 403);
  }

  return next();
};

export default isAuth;
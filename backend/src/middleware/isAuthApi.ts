import { Request, Response, NextFunction } from "express";

import AppError from "../errors/AppError";
import CheckSettings from "../helpers/CheckSettings";
import { tokenMatches } from "./isMarcelaInternal";

const API_TOKEN_KEY = "userApiToken";
// O seed grava um UUID (36 caracteres).
const MIN_TOKEN_LENGTH = 32;

const isAuthApi = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    throw new AppError("ERR_SESSION_EXPIRED", 401);
  }

  const [, token] = authHeader.split(" ");

  try {
    // Busca sempre pela chave da API, nunca pelo valor recebido.
    const expected = await CheckSettings(API_TOKEN_KEY);

    if (
      !expected ||
      expected.length < MIN_TOKEN_LENGTH ||
      !tokenMatches(token, expected)
    ) {
      throw new AppError("ERR_SESSION_EXPIRED", 401);
    }
  } catch (err) {
    console.log(err);
    throw new AppError(
      "Invalid token. We'll try to assign a new one on next request",
      403
    );
  }

  return next();
};

export default isAuthApi;

import express from "express";
import { authRouter, requireAuth, type LoginLimit } from "./auth.js";
import { groupsRouter } from "./groups.js";
import { errorHandler } from "./errors.js";
import type { Rates } from "./rates.js";
import type { Store } from "./store.js";

export type AppOptions = {
  store: Store;
  rates: Rates;
  jwtSecret: string;
  bcryptRounds?: number;
  loginLimit?: LoginLimit;
};

export function createApp({ store, rates, jwtSecret, bcryptRounds = 10, loginLimit }: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.use(express.json({ limit: "100kb" }));

  app.use("/api/auth", authRouter({ store, jwtSecret, bcryptRounds, loginLimit }));
  app.get("/api/currencies", (_req, res) => {
    res.json(Object.keys(rates));
  });
  app.use("/api/groups", groupsRouter({ store, rates, requireAuth: requireAuth({ store, jwtSecret }) }));
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(errorHandler);
  return app;
}

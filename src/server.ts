import { fileURLToPath } from "node:url";
import express from "express";
import { createApp } from "./app.js";
import { createStore } from "./store.js";
import { loadRates } from "./rates.js";
import { loadOrCreateSecret } from "./secret.js";

const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));
const DB_PATH = process.env.DB_PATH ?? `${DATA_DIR}db.json`;
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));

// Use JWT_SECRET if given, otherwise a secret saved in data/ so logins survive restarts.
const jwtSecret = process.env.JWT_SECRET ?? (await loadOrCreateSecret(`${DATA_DIR}jwt-secret`));

const app = createApp({ store: createStore(DB_PATH), rates: loadRates(), jwtSecret });
app.use(express.static(PUBLIC_DIR));

app.listen(PORT, () => {
  console.log(`Evenly running at http://localhost:${PORT}`);
  console.log(`Data file: ${DB_PATH}`);
});

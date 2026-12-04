import { Router, type RequestHandler } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";
import type { Store, User } from "./store.js";

const TOKEN_TTL = "1h";
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72; // bcrypt ignores anything after 72 bytes
const MAX_NAME_LENGTH = 50;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type LoginLimit = { maxAttempts: number; windowMs: number };
const DEFAULT_LOGIN_LIMIT: LoginLimit = { maxAttempts: 5, windowMs: 15 * 60 * 1000 };

export type AuthOptions = { store: Store; jwtSecret: string; bcryptRounds: number; loginLimit?: LoginLimit };

/** What the API returns for a user (never the password hash). */
export const publicUser = ({ id, name, email }: User) => ({ id, name, email });

export const normaliseEmail = (email: unknown) =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

export function authRouter({ store, jwtSecret, bcryptRounds, loginLimit = DEFAULT_LOGIN_LIMIT }: AuthOptions): Router {
  const router = Router();
  // Failed logins per "ip|email", kept in memory (resets when the server restarts).
  const failures = new Map<string, { count: number; firstAt: number }>();

  router.post("/register", async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = normaliseEmail(req.body?.email);
    const password = req.body?.password;

    if (!name) throw new HttpError(400, "Name is required");
    if (name.length > MAX_NAME_LENGTH) throw new HttpError(400, `Name must be at most ${MAX_NAME_LENGTH} characters`);
    if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
      throw new HttpError(400, "A valid email is required");
    }
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
      throw new HttpError(400, "Password is too long (max 72 bytes)");
    }

    const passwordHash = await bcrypt.hash(password, bcryptRounds);
    const user = await store.update((data) => {
      if (data.users.some((u) => u.email === email)) {
        throw new HttpError(409, "An account with this email already exists");
      }
      const created: User = {
        id: randomUUID(),
        name,
        email,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      data.users.push(created);
      return created;
    });
    res.status(201).json(publicUser(user));
  });

  router.post("/login", async (req, res) => {
    const email = normaliseEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const key = `${req.ip}|${email}`;
    const now = Date.now();
    const entry = failures.get(key);
    if (entry && now - entry.firstAt >= loginLimit.windowMs) failures.delete(key);
    const current = failures.get(key);
    if (current && current.count >= loginLimit.maxAttempts) {
      const minutes = Math.ceil((current.firstAt + loginLimit.windowMs - now) / 60_000);
      throw new HttpError(429, `Too many failed login attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    }

    const user = (await store.read()).users.find((u) => u.email === email);

    // Same message for unknown email and wrong password: don't reveal which emails exist.
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      failures.set(key, { count: (current?.count ?? 0) + 1, firstAt: current?.firstAt ?? now });
      throw new HttpError(401, "Invalid email or password");
    }
    failures.delete(key);
    const token = jwt.sign({ sub: user.id }, jwtSecret, { expiresIn: TOKEN_TTL });
    res.json({ token, user: publicUser(user) });
  });

  router.get("/me", requireAuth({ store, jwtSecret }), (_req, res) => {
    res.json(publicUser(res.locals.user as User));
  });

  return router;
}

/** Checks the "Authorization: Bearer <token>" header and loads the user into res.locals.user. */
export function requireAuth({ store, jwtSecret }: Pick<AuthOptions, "store" | "jwtSecret">): RequestHandler {
  return async (req, res, next) => {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) throw new HttpError(401, "Login required");

    let userId: string;
    try {
      userId = (jwt.verify(token, jwtSecret) as jwt.JwtPayload).sub ?? "";
    } catch {
      throw new HttpError(401, "Session expired or invalid, please log in again");
    }
    const user = (await store.read()).users.find((u) => u.id === userId);
    if (!user) throw new HttpError(401, "Session expired or invalid, please log in again");

    res.locals.user = user;
    next();
  };
}

import { Request, Response, NextFunction, Router } from "express";
import { Pool } from "pg";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { Diet } from "./guardrails";

const configuredJwtSecret = process.env.JWT_SECRET;
if (!configuredJwtSecret && process.env.NODE_ENV === "production") {
  throw new Error("JWT_SECRET must be set in production");
}
const JWT_SECRET = configuredJwtSecret || "dev-secret-change-in-prod";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  default_budget: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function createAuthRouter(pool: Pool) {
  const router = Router();

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Missing or invalid Authorization header" });
    }
    const token = header.slice(7).trim();

    let byToken;
    try {
      byToken = await pool.query(
        `SELECT id, email, name, city, address, lat, lng, diet, allergens, default_budget
         FROM users WHERE api_token = $1 LIMIT 1`,
        [token]
      );
    } catch (error) {
      return next(error);
    }
    if (byToken.rows.length > 0) {
      req.user = byToken.rows[0];
      return next();
    }

    let payload: jwt.JwtPayload;
    try {
      const verified = jwt.verify(token, JWT_SECRET);
      if (typeof verified === "string" || typeof verified.userId !== "string") {
        return res.status(401).json({ error: "Invalid or expired token" });
      }
      payload = verified;
    } catch {
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    try {
      const byId = await pool.query(
        `SELECT id, email, name, city, address, lat, lng, diet, allergens, default_budget
         FROM users WHERE id = $1 LIMIT 1`,
        [payload.userId]
      );
      if (byId.rows.length === 0) {
        return res.status(401).json({ error: "User not found" });
      }
      req.user = byId.rows[0];
      return next();
    } catch (error) {
      return next(error);
    }
  };

  const evalTokenSchema = z.object({
    diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
    allergens: z.array(z.string()).default([]),
    city: z.string().min(1),
    budget: z.number().int().positive().default(500),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  }).refine((profile) => (profile.lat === undefined) === (profile.lng === undefined), {
    message: "lat and lng must be supplied together",
  });

  router.post("/eval/token", async (req: Request, res: Response, next: NextFunction) => {
    const parsed = evalTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid eval profile", details: parsed.error.flatten() });
    }
    const { diet, allergens, city, budget, lat, lng } = parsed.data;
    const token = `tw_${crypto.randomBytes(24).toString("hex")}`;
    const email = `eval_${crypto.randomUUID()}@twiggy.local`;
    const id = crypto.randomUUID();

    try {
      await pool.query(
        `INSERT INTO users (id, email, password_hash, name, city, diet, allergens, default_budget, api_token, lat, lng)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, email, "eval-no-login", "Eval User", city, diet, allergens, budget, token, lat ?? null, lng ?? null]
      );
      return res.json({ token });
    } catch (error) {
      return next(error);
    }
  });

  const signupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6),
    name: z.string().min(1),
    city: z.string().min(1),
    address: z.string().optional(),
    diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
    allergens: z.array(z.string()).default([]),
    default_budget: z.number().int().positive().default(500),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  }).refine((profile) => (profile.lat === undefined) === (profile.lng === undefined), {
    message: "lat and lng must be supplied together",
  });

  router.post("/auth/signup", async (req: Request, res: Response, next: NextFunction) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.flatten() });
    }
    const { email, password, name, city, address, diet, allergens, default_budget, lat, lng } = parsed.data;
    try {
      const passwordHash = await bcrypt.hash(password, 10);
      const id = crypto.randomUUID();
      const apiToken = `tw_${crypto.randomBytes(24).toString("hex")}`;
      const result = await pool.query(
        `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, default_budget, api_token)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, email, name, city, address, lat, lng, diet, allergens, default_budget`,
        [
          id,
          email.toLowerCase(),
          passwordHash,
          name,
          city,
          address ?? null,
          lat ?? null,
          lng ?? null,
          diet,
          allergens,
          default_budget,
          apiToken,
        ]
      );
      const token = jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: "7d" });
      return res.status(201).json({ token, user: result.rows[0] });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        return res.status(409).json({ error: "Email already exists" });
      }
      return next(error);
    }
  });

  router.post("/auth/login", async (req: Request, res: Response, next: NextFunction) => {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password required" });
    }

    try {
      const result = await pool.query(
        `SELECT id, email, password_hash, name, city, address, lat, lng, diet, allergens, default_budget
         FROM users WHERE email = $1 LIMIT 1`,
        [String(email).toLowerCase()]
      );
      if (result.rows.length === 0) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const user = result.rows[0];
      const ok = await bcrypt.compare(password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ error: "Invalid credentials" });
      }
      const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: "7d" });
      return res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          city: user.city,
          address: user.address,
          lat: user.lat,
          lng: user.lng,
          diet: user.diet,
          allergens: user.allergens,
          default_budget: user.default_budget,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get("/auth/me", requireAuth, (req: Request, res: Response) => {
    return res.json({ user: req.user });
  });

  router.patch("/auth/profile", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
    const profilePatchSchema = z.object({
      city: z.string().trim().min(1).optional(),
      address: z.string().nullable().optional(),
      diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
      allergens: z.array(z.string()).optional(),
      default_budget: z.number().int().positive().optional(),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
    }).refine((profile) => {
      const hasLat = Object.hasOwn(profile, "lat");
      const hasLng = Object.hasOwn(profile, "lng");
      return hasLat === hasLng && (profile.lat !== null) === (profile.lng !== null);
    }, {
      message: "lat and lng must be updated or cleared together",
    });
    const parsed = profilePatchSchema.safeParse(req.body ?? {});
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      return res.status(400).json({
        error: "Invalid profile update",
        details: parsed.success ? undefined : parsed.error.flatten(),
      });
    }

    const { city, address, diet, allergens, default_budget, lat, lng } = parsed.data;
    const hasAddress = Object.hasOwn(parsed.data, "address");
    const hasLocation = Object.hasOwn(parsed.data, "lat");
    try {
      const result = await pool.query(
        `UPDATE users
         SET city = COALESCE($1, city),
             address = CASE WHEN $2 THEN $3 ELSE address END,
             diet = COALESCE($4, diet),
             allergens = COALESCE($5, allergens),
             default_budget = COALESCE($6, default_budget),
             lat = CASE WHEN $7 THEN $8 ELSE lat END,
             lng = CASE WHEN $7 THEN $9 ELSE lng END
         WHERE id = $10
         RETURNING id, email, name, city, address, lat, lng, diet, allergens, default_budget`,
        [
          city ?? null,
          hasAddress,
          address ?? null,
          diet ?? null,
          allergens ?? null,
          default_budget ?? null,
          hasLocation,
          lat ?? null,
          lng ?? null,
          req.user!.id,
        ]
      );
      return res.json({ user: result.rows[0] });
    } catch (error) {
      return next(error);
    }
  });

  return { router, requireAuth };
}

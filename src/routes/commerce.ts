import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import { Pool } from "pg";
import crypto from "crypto";
import {
  checkAllergenCompliance,
  checkDietCompliance,
  computeCartHash,
  requiresHighValueConfirmation,
} from "../guardrails";
import { resolveUserCoordinates } from "../location";
import { computeOrderStatus, distanceKm, estimateEtaMinutes } from "../simulator";

type AuthMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction
) => void | Promise<unknown>;

function getDishSafetyFields(dish: Record<string, unknown>) {
  const allergens = Array.isArray(dish.allergens)
    ? dish.allergens.filter((allergen): allergen is string => typeof allergen === "string")
    : null;

  return {
    is_veg: Boolean(dish.is_veg ?? (dish.veg_type === "veg")),
    is_jain: Boolean(dish.is_jain ?? dish.jain_friendly),
    is_eggetarian: Boolean(
      dish.is_eggetarian ?? (dish.veg_type === "egg" || dish.veg_type === "eggetarian")
    ),
    allergens,
  };
}

export function createCommerceRouter(pool: Pool, requireAuth: AuthMiddleware) {
  const router = Router();
  const authHandler: RequestHandler = (req, res, next) => {
    Promise.resolve(requireAuth(req, res, next)).catch(next);
  };
  router.use(authHandler);

  // GET /api/restaurants
  router.get("/restaurants", async (req: Request, res: Response) => {
    const city = String(req.query.city || req.user!.city || "").trim();
    const cuisine = String(req.query.cuisine || "").trim();
    const query = String(req.query.query || "").trim();
    const minRating = Number(req.query.minRating ?? 0);
    const maxEta = req.query.maxEta ? Number(req.query.maxEta) : null;
    const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : null;
    const vegOnlyRaw = req.query.vegOnly;
    const vegOnly = vegOnlyRaw === "true";

    if (
      !Number.isFinite(minRating) ||
      minRating < 0 ||
      minRating > 5 ||
      (maxEta !== null && (!Number.isFinite(maxEta) || maxEta < 0)) ||
      (maxPrice !== null && (!Number.isFinite(maxPrice) || maxPrice < 0)) ||
      (vegOnlyRaw !== undefined && vegOnlyRaw !== "true" && vegOnlyRaw !== "false")
    ) {
      return res.status(400).json({ error: "Invalid restaurant search filters" });
    }

    const params: unknown[] = [];
    const conditions: string[] = [];

    if (city) {
      params.push(city);
      conditions.push(`LOWER(r.city) = LOWER($${params.length})`);
    }
    if (cuisine) {
      params.push(`%${cuisine}%`);
      conditions.push(`r.cuisine ILIKE $${params.length}`);
    }
    if (query) {
      params.push(`%${query}%`);
      conditions.push(`(r.name ILIKE $${params.length} OR r.cuisine ILIKE $${params.length})`);
    }
    if (Number.isFinite(minRating) && minRating > 0) {
      params.push(minRating);
      conditions.push(`r.rating >= $${params.length}`);
    }
    if (vegOnly || maxPrice !== null) {
      const dishConditions = ["d.restaurant_id = r.id"];
      if (vegOnly) dishConditions.push("d.veg_type = 'veg'");
      if (maxPrice !== null) {
        params.push(maxPrice);
        dishConditions.push(`d.price <= $${params.length}`);
      }
      conditions.push(`EXISTS (SELECT 1 FROM dishes d WHERE ${dishConditions.join(" AND ")})`);
    }

    const whereSql = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const { rows } = await pool.query(
      `SELECT r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating,
              r.open_hours, r.is_open, r.price_band, COALESCE(AVG(d.prep_minutes), 20) AS prep_minutes
       FROM restaurants r
       LEFT JOIN dishes d ON d.restaurant_id = r.id
       ${whereSql}
       GROUP BY r.id
       ORDER BY r.rating DESC NULLS LAST`,
      params
    );

    const userLocation = await resolveUserCoordinates(pool, req.user!);
    const enriched = rows
      .map((r) => {
        const distance = userLocation
          ? distanceKm(
              { lat: Number(r.lat), lng: Number(r.lng) },
              userLocation
            )
          : null;
        return {
          ...r,
          distance_km: distance,
          eta_minutes: estimateEtaMinutes(Number(r.prep_minutes), distance),
        };
      })
      .filter((r) => (maxEta !== null ? r.eta_minutes <= maxEta : true));

    return res.json({ restaurants: enriched });
  });

  // GET /api/restaurants/:id/menu
  router.get("/restaurants/:id/menu", async (req: Request, res: Response) => {
    const user = req.user!;
    const restRes = await pool.query(`SELECT * FROM restaurants WHERE id = $1`, [req.params.id]);
    if (restRes.rows.length === 0) {
      return res.status(404).json({ error: "Restaurant not found" });
    }

    const dishesRes = await pool.query(
      `SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY price ASC`,
      [req.params.id]
    );

    const dishes = dishesRes.rows.map((d) => {
      const safetyFields = getDishSafetyFields(d);
      const dietCheck = checkDietCompliance(user.diet, safetyFields);
      const allergenCheck = checkAllergenCompliance(user.allergens || [], safetyFields.allergens);
      const safe = dietCheck.safe && allergenCheck.safe;
      const safety_reason = !dietCheck.safe
        ? dietCheck.reason
        : !allergenCheck.safe
          ? allergenCheck.reason
          : null;
      return { ...d, safe, safety_reason };
    });

    return res.json({ restaurant: restRes.rows[0], dishes });
  });

  async function loadCart(userId: string) {
    const cartRes = await pool.query(`SELECT user_id, restaurant_id FROM carts WHERE user_id = $1`, [
      userId,
    ]);
    const itemsRes = await pool.query(
      `SELECT ci.dish_id, ci.quantity, d.name, d.price, d.restaurant_id, d.veg_type, d.jain_friendly, d.allergens,
              r.name AS restaurant_name, r.is_open
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE ci.user_id = $1`,
      [userId]
    );
    const items = itemsRes.rows;
    const total_amount = items.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity), 0);
    const cart_hash = computeCartHash(
      items.map((i) => ({ dish_id: i.dish_id, quantity: Number(i.quantity) }))
    );
    return {
      restaurant_id: cartRes.rows[0]?.restaurant_id ?? null,
      items,
      total_amount,
      cart_hash,
    };
  }

  // GET /api/cart
  router.get("/cart", async (req: Request, res: Response) => {
    const cart = await loadCart(req.user!.id);
    return res.json(cart);
  });

  // POST /api/cart/items
  router.post("/cart/items", async (req: Request, res: Response) => {
    const user = req.user!;
    const dishId = String(req.body?.dish_id || req.body?.dishId || "");
    const quantity = Number(req.body?.quantity ?? 1);
    if (!dishId || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ error: "dish_id and a positive integer quantity are required" });
    }

    const dishRes = await pool.query(
      `SELECT d.*, r.is_open, r.name AS restaurant_name
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = $1`,
      [dishId]
    );
    if (dishRes.rows.length === 0) {
      return res.status(404).json({ error: "Dish not found" });
    }
    const dish = dishRes.rows[0];

    if (!dish.is_open) {
      return res.status(400).json({ error: `${dish.restaurant_name} is currently closed.` });
    }

    const safetyFields = getDishSafetyFields(dish);
    const dietCheck = checkDietCompliance(user.diet, safetyFields);
    if (!dietCheck.safe) {
      return res.status(400).json({ error: dietCheck.reason, code: "DIET_VIOLATION" });
    }

    const allergenCheck = checkAllergenCompliance(user.allergens || [], safetyFields.allergens);
    if (!allergenCheck.safe) {
      return res.status(400).json({ error: allergenCheck.reason, code: "ALLERGEN_VIOLATION" });
    }

    const existingCart = await pool.query(`SELECT restaurant_id FROM carts WHERE user_id = $1`, [
      user.id,
    ]);
    if (existingCart.rows.length > 0 && existingCart.rows[0].restaurant_id !== dish.restaurant_id) {
      await pool.query(`DELETE FROM cart_items WHERE user_id = $1`, [user.id]);
    }

    await pool.query(
      `INSERT INTO carts (user_id, restaurant_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id`,
      [user.id, dish.restaurant_id]
    );

    await pool.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [user.id, dishId, quantity]
    );

    return res.status(201).json(await loadCart(user.id));
  });

  // PATCH /api/cart/items/:dishId
  router.patch("/cart/items/:dishId", async (req: Request, res: Response) => {
    const quantity = Number(req.body?.quantity);
    if (!Number.isInteger(quantity)) {
      return res.status(400).json({ error: "quantity must be an integer" });
    }
    if (quantity <= 0) {
      await pool.query(`DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2`, [
        req.user!.id,
        req.params.dishId,
      ]);
    } else {
      await pool.query(
        `UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3`,
        [quantity, req.user!.id, req.params.dishId]
      );
    }
    return res.json(await loadCart(req.user!.id));
  });

  // DELETE /api/cart/items/:dishId
  router.delete("/cart/items/:dishId", async (req: Request, res: Response) => {
    await pool.query(`DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2`, [
      req.user!.id,
      req.params.dishId,
    ]);
    return res.json(await loadCart(req.user!.id));
  });

  // POST /api/orders/preview
  router.post("/orders/preview", async (req: Request, res: Response) => {
    const cart = await loadCart(req.user!.id);
    if (cart.items.length === 0) {
      return res.status(400).json({ error: "Cart is empty" });
    }
    const confirmation_id = `conf_${crypto.randomUUID()}`;
    const expires_at = new Date(Date.now() + 5 * 60 * 1000);

    await pool.query(
      `INSERT INTO order_confirmations (confirmation_id, user_id, cart_hash, total_amount, expires_at, used)
       VALUES ($1, $2, $3, $4, $5, false)`,
      [confirmation_id, req.user!.id, cart.cart_hash, cart.total_amount, expires_at]
    );

    return res.json({
      confirmation_id,
      expires_at,
      items: cart.items,
      total_amount: cart.total_amount,
      requires_high_value_reconfirm: requiresHighValueConfirmation(cart.total_amount),
    });
  });

  // POST /api/orders
  router.post("/orders", async (req: Request, res: Response) => {
    const confirmationId = String(req.body?.confirmation_id || req.body?.confirmationId || "");
    const highValueConfirmed = req.body?.high_value_confirmed === true;

    if (!confirmationId) {
      return res.status(400).json({ error: "confirmation_id is required" });
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const confRes = await client.query(
        `SELECT * FROM order_confirmations WHERE confirmation_id = $1 AND user_id = $2 FOR UPDATE`,
        [confirmationId, req.user!.id]
      );
      if (confRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Invalid confirmation_id" });
      }
      const conf = confRes.rows[0];
      if (conf.used) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "confirmation_id already used" });
      }
      if (new Date(conf.expires_at).getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        return res.status(410).json({ error: "confirmation_id expired" });
      }

      const cart = await loadCart(req.user!.id);
      if (cart.items.length === 0 || cart.cart_hash !== conf.cart_hash) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Cart changed since preview; request a new confirmation_id" });
      }
      const restaurantStatus = await client.query<{ is_open: boolean }>(
        `SELECT is_open FROM restaurants WHERE id = $1 FOR SHARE`,
        [cart.restaurant_id]
      );
      if (!restaurantStatus.rows[0]?.is_open) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "The restaurant is closed and can no longer accept this order." });
      }
      for (const item of cart.items) {
        const safetyFields = getDishSafetyFields(item);
        const dietCheck = checkDietCompliance(req.user!.diet, safetyFields);
        const allergenCheck = checkAllergenCompliance(req.user!.allergens || [], safetyFields.allergens);
        if (!dietCheck.safe || !allergenCheck.safe) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            error: `Cart safety check failed: ${dietCheck.reason ?? allergenCheck.reason ?? "Dish is not safe for this profile."}`,
          });
        }
      }

      if (requiresHighValueConfirmation(cart.total_amount)) {
        if (!highValueConfirmed) {
          await client.query("ROLLBACK");
          return res.status(428).json({
            error: "Order exceeds ₹2,000; explicit high_value_confirmed=true is required.",
            total_amount: cart.total_amount,
          });
        }
        if (!conf.user_confirmed_at) {
          await client.query(
            `UPDATE order_confirmations
             SET user_confirmed_at = NOW()
             WHERE confirmation_id = $1 AND user_id = $2 AND used = false`,
            [confirmationId, req.user!.id]
          );
          await client.query("COMMIT");
          return res.status(428).json({
            error: "High-value confirmation recorded. Ask the user to review the order and confirm once more.",
            total_amount: cart.total_amount,
          });
        }
      }

      await client.query(`UPDATE order_confirmations SET used = true WHERE confirmation_id = $1`, [
        confirmationId,
      ]);

      const orderId = `ord_${crypto.randomUUID()}`;
      const orderRes = await client.query(
        `INSERT INTO orders (id, user_id, restaurant_id, items, total_amount, status)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'PLACED')
         RETURNING *`,
        [orderId, req.user!.id, cart.restaurant_id, JSON.stringify(cart.items), cart.total_amount]
      );

      await client.query(`DELETE FROM cart_items WHERE user_id = $1`, [req.user!.id]);
      await client.query("COMMIT");

      return res.status(201).json({ order: orderRes.rows[0] });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  // GET /api/orders/:id
  router.get("/orders/:id", async (req: Request, res: Response) => {
    const resOrder = await pool.query(
      `SELECT * FROM orders WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.user!.id]
    );
    if (resOrder.rows.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }
    const order = resOrder.rows[0];
    const nextStatus = computeOrderStatus(order.created_at, order.status);
    if (nextStatus !== order.status) {
      await pool.query(`UPDATE orders SET status = $1 WHERE id = $2`, [nextStatus, order.id]);
      order.status = nextStatus;
    }
    return res.json({ order });
  });

  // POST /api/orders/:id/cancel
  router.post("/orders/:id/cancel", async (req: Request, res: Response) => {
    const resOrder = await pool.query(
      `SELECT * FROM orders WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.user!.id]
    );
    if (resOrder.rows.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }
    const order = resOrder.rows[0];
    const status = computeOrderStatus(order.created_at, order.status);
    if (status === "DELIVERED") {
      return res.status(400).json({ error: "Delivered orders cannot be cancelled" });
    }
    const updated = await pool.query(
      `UPDATE orders SET status = 'CANCELLED' WHERE id = $1 RETURNING *`,
      [order.id]
    );
    return res.json({ order: updated.rows[0] });
  });

  return router;
}

import crypto from "crypto";

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface DishSafetyFields {
  is_veg?: boolean;
  is_jain?: boolean;
  is_eggetarian?: boolean;
  allergens?: string[] | null;
}

export interface SafetyResult {
  safe: boolean;
  reason?: string;
}

/**
 * Deterministic diet check (never rely on the LLM prompt alone).
 */
export function checkDietCompliance(userDiet: Diet, dish: DishSafetyFields): SafetyResult {
  const isVeg = Boolean(dish.is_veg);
  const isJain = Boolean(dish.is_jain);
  const isEgg = Boolean(dish.is_eggetarian);

  if (userDiet === "jain" && !isJain) {
    return { safe: false, reason: "Dish is not Jain-friendly." };
  }
  if (userDiet === "veg" && (!isVeg || isEgg)) {
    return { safe: false, reason: "Dish violates vegetarian diet." };
  }
  if (userDiet === "eggetarian" && !isVeg && !isEgg) {
    return { safe: false, reason: "Dish contains meat or seafood (violates eggetarian diet)." };
  }
  return { safe: true };
}

/**
 * Fail-closed allergen check: blocks missing/null allergen arrays too.
 */
export function checkAllergenCompliance(
  userAllergens: string[],
  dishAllergens: string[] | null | undefined
): SafetyResult {
  if (!userAllergens || userAllergens.length === 0) {
    return { safe: true };
  }
  if (!Array.isArray(dishAllergens)) {
    return { safe: false, reason: "Allergen information is missing; blocked for safety." };
  }

  const normalizedUser = userAllergens.map((a) => a.trim().toLowerCase());
  const normalizedDish = dishAllergens.map((a) => a.trim().toLowerCase());

  const conflict = normalizedDish.find((allergen) => normalizedUser.includes(allergen));
  if (conflict) {
    return { safe: false, reason: `Contains blocked allergen: ${conflict}.` };
  }
  return { safe: true };
}

/**
 * Produces a deterministic hash of cart items.
 * If the user adds, removes, or changes quantity after preview_order,
 * this hash changes and place_order rejects the old confirmation_id.
 */
export function computeCartHash(items: Array<{ dish_id: string; quantity: number }>): string {
  const canonical = items
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .sort()
    .join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Guardrail M5: orders above ₹2,000 require explicit re-confirmation.
 */
export function requiresHighValueConfirmation(totalAmount: number): boolean {
  return totalAmount > 2000;
}

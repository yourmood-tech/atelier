import type {
  Direction,
  KatanaRecipe,
  KatanaRecipeIngredient,
  KatanaRecipeIngredientWithSupplier,
  KatanaSupplier,
  KatanaPurchaseOrder,
  KatanaPurchaseOrderRow,
} from "./types";

type KatanaVariant = {
  id: number;
  product_id?: number | null;
  material_id?: number | null;
  sku?: string | null;
  name?: string | null;
  internal_barcode?: string | null;
  registered_barcode?: string | null;
};

type KatanaProduct = {
  id: number;
  name?: string | null;
};

type KatanaMovementInput = {
  barcode: string;
  direction: Direction;
  quantity: number;
};

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

const BASE_URL = process.env.KATANA_BASE_URL!;
const API_KEY = process.env.KATANA_API_KEY!;
const DEFAULT_LOCATION_ID = Number(process.env.KATANA_DEFAULT_LOCATION_ID!);

const VARIANT_CACHE_TTL_MS = 10 * 60 * 1000;
const PRODUCT_CACHE_TTL_MS = 10 * 60 * 1000;
const SUPPLIER_CACHE_TTL_MS = 10 * 60 * 1000;

const variantCache = new Map<string, CacheEntry<KatanaVariant>>();
const productNameCache = new Map<number, CacheEntry<string>>();
const supplierNameCache = new Map<number, CacheEntry<string>>();
let supplierCachePopulatedAt = 0;
let openPosCache: CacheEntry<Record<string, unknown>[]> | null = null;
const OPEN_POS_CACHE_TTL_MS = 5 * 60 * 1000;

function getCachedValue<T>(cache: Map<any, CacheEntry<T>>, key: any): T | null {
  const entry = cache.get(key);

  if (!entry) {
    return null;
  }

  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }

  return entry.value;
}

function setCachedValue<T>(
  cache: Map<any, CacheEntry<T>>,
  key: any,
  value: T,
  ttlMs: number
) {
  cache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

async function katanaFetch(path: string, init?: RequestInit, retries = 5) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    cache: "no-store",
  });

  if (res.status === 429 && retries > 0) {
    // Katana = 60 req/min. Préférer x-ratelimit-reset (epoch ms) au Retry-After,
    // borné à 15s pour ne pas faire expirer la fonction.
    const retryAfterHeader = Number(res.headers.get("Retry-After"));
    const resetMs = Number(res.headers.get("x-ratelimit-reset"));
    let waitMs = 1000;
    if (!isNaN(retryAfterHeader) && retryAfterHeader > 0) {
      waitMs = retryAfterHeader * 1000;
    } else if (!isNaN(resetMs) && resetMs > Date.now()) {
      waitMs = resetMs - Date.now();
    }
    waitMs = Math.min(Math.max(waitMs, 1000), 15000);
    await new Promise((r) => setTimeout(r, waitMs));
    return katanaFetch(path, init, retries - 1);
  }

  // Erreur interne transitoire côté Katana (500/502/503/504) → réessai borné.
  // Sûr car un 5xx signifie que l'opération a échoué (rien créé).
  if (res.status >= 500 && retries > 0) {
    const attempt = 6 - retries; // 1, 2, 3...
    await new Promise((r) => setTimeout(r, Math.min(1000 * attempt, 5000)));
    return katanaFetch(path, init, retries - 1);
  }

  const rawText = await res.text();

  let data: unknown = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = { rawText };
  }

  if (!res.ok) {
    throw new Error(`Katana ${res.status} on ${path}: ${JSON.stringify(data)}`);
  }

  return data;
}

async function findVariantByBarcode(barcode: string): Promise<KatanaVariant> {
  const cached = getCachedValue(variantCache, barcode);
  if (cached) {
    return cached;
  }

  const data = (await katanaFetch(
    `/v1/variants?internal_barcode=${encodeURIComponent(barcode)}`,
    { method: "GET" }
  )) as { data?: KatanaVariant[] };

  if (!data?.data?.length) {
    throw new Error(`Barcode introuvable dans Katana: ${barcode}`);
  }

  if (data.data.length > 1) {
    throw new Error(`Barcode non unique dans Katana: ${barcode}`);
  }

  const variant = data.data[0];
  setCachedValue(variantCache, barcode, variant, VARIANT_CACHE_TTL_MS);

  return variant;
}

async function getProductName(productId: number): Promise<string> {
  const cached = getCachedValue(productNameCache, productId);
  if (cached) {
    return cached;
  }

  const product = (await katanaFetch(`/v1/products/${productId}`, {
    method: "GET",
  })) as KatanaProduct;

  const productName = product?.name?.trim() || "";
  setCachedValue(productNameCache, productId, productName, PRODUCT_CACHE_TTL_MS);

  return productName;
}

async function resolveVariantLabel(variant: KatanaVariant): Promise<string> {
  if (typeof variant.name === "string" && variant.name.trim()) {
    return variant.name.trim();
  }

  if (variant.product_id) {
    const productName = await getProductName(variant.product_id);

    if (productName && variant.sku) {
      return `${productName} - ${variant.sku}`;
    }

    if (productName) {
      return productName;
    }
  }

  if (typeof variant.sku === "string" && variant.sku.trim()) {
    return variant.sku.trim();
  }

  return "";
}

function makeStockAdjustmentNumber() {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const randomSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `SCN-${ts}-${randomSuffix}`;
}

async function createStockAdjustment(params: {
  variantId: number;
  quantity: number;
}) {
  const payload = {
    stock_adjustment_number: makeStockAdjustmentNumber(),
    location_id: DEFAULT_LOCATION_ID,
    stock_adjustment_rows: [
      {
        variant_id: params.variantId,
        quantity: params.quantity,
      },
    ],
  };

  return katanaFetch("/v1/stock_adjustments", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Scan rupture (décidé avec Philippe le 31.10.2026) : la matière cochée comme manquante
// est remise à zéro dans le tiroir, pour que Katana (et le réassort) voie la rupture.
// Le stock est relu juste avant : un stock négatif remonte aussi à zéro.
export async function zeroMaterialStock(
  variantIds: number[],
  reason: string
): Promise<{ variantId: number; before: number }[]> {
  // seulement la ligne du tiroir (pas de repli sur un autre emplacement, contrairement à getVariantStock)
  const before = await Promise.all(
    variantIds.map(async (variantId) => {
      const data = (await katanaFetch(`/v1/inventory?variant_id=${variantId}&location_id=${DEFAULT_LOCATION_ID}`, { method: "GET" })) as { data?: Record<string, unknown>[] };
      const row = (data?.data ?? []).find((r) => Number(r.location_id) === DEFAULT_LOCATION_ID && Number(r.variant_id) === variantId);
      return { variantId, before: Number(row?.quantity_in_stock ?? 0) };
    })
  );
  const rows = before.filter((b) => b.before !== 0);
  if (!rows.length) return before;
  await katanaFetch("/v1/stock_adjustments", {
    method: "POST",
    body: JSON.stringify({
      stock_adjustment_number: makeStockAdjustmentNumber().replace("SCN-", "RUPT-"),
      location_id: DEFAULT_LOCATION_ID,
      reason,
      stock_adjustment_rows: rows.map((b) => ({ variant_id: b.variantId, quantity: -b.before })),
    }),
  });
  return before;
}

async function getSupplierName(supplierId: number): Promise<string> {
  const cached = getCachedValue(supplierNameCache, supplierId);
  if (cached !== null) return cached;

  // Populate cache from full list — /v1/suppliers/{id} doesn't exist in Katana API
  if (Date.now() - supplierCachePopulatedAt > SUPPLIER_CACHE_TTL_MS) {
    const data = (await katanaFetch("/v1/suppliers?limit=300", {
      method: "GET",
    })) as { data?: { id: number; name: string }[] };

    supplierCachePopulatedAt = Date.now();
    for (const sup of data?.data ?? []) {
      setCachedValue(supplierNameCache, sup.id, sup.name ?? "", SUPPLIER_CACHE_TTL_MS);
    }
  }

  return getCachedValue(supplierNameCache, supplierId) ?? "";
}

export async function getAllKatanaSuppliers(): Promise<{ id: number; name: string }[]> {
  const data = (await katanaFetch("/v1/suppliers?limit=300", { method: "GET" })) as {
    data?: { id: number; name: string }[];
  };
  return (data?.data ?? []).map((s) => ({ id: s.id, name: s.name ?? "" }));
}

export async function searchRecipes(query: string, limit = 20): Promise<KatanaRecipe[]> {
  const params = new URLSearchParams({ search: query, limit: String(limit) });
  const data = (await katanaFetch(`/v1/products?${params}`, { method: "GET" })) as {
    data?: Record<string, unknown>[];
  };

  if (!data?.data?.length) return [];

  return data.data.map((product) => ({
    id: product.id as number,
    name: (product.name as string) ?? "",
    sku: (product.sku as string | null) ?? null,
    ingredients: ((product.recipe_rows as Record<string, unknown>[]) ?? []).map(
      (row): KatanaRecipeIngredient => ({
        id: (row.ingredient_id ?? row.id) as number,
        name: ((row.ingredient_name ?? row.name) as string) ?? "",
        sku: ((row.ingredient_sku ?? row.sku) as string | null) ?? null,
        quantity: (row.quantity as number) ?? 1,
        unit: (row.unit as string | null) ?? null,
      })
    ),
  }));
}

export async function getRecipeWithSuppliers(shopifyVariantSku: string): Promise<{
  id: number;
  name: string;
  sku: string | null;
  ingredients: KatanaRecipeIngredientWithSupplier[];
} | null> {
  // 1. Find the Katana variant by exact SKU
  const variantData = (await katanaFetch(
    `/v1/variants?sku=${encodeURIComponent(shopifyVariantSku)}&limit=3`,
    { method: "GET" }
  )) as { data?: Record<string, unknown>[] };

  const katanaVariant = variantData?.data?.[0];
  if (!katanaVariant) return null;

  const katanaVariantId = katanaVariant.id as number;
  const productId = katanaVariant.product_id as number;
  if (!productId) return null;

  // 2. Fetch product name + all recipe rows for this product
  // Katana renvoie au plus 250 lignes par page : une fiche à beaucoup de variantes
  // (Exoplanète : 16 couleurs × 12 tailles × 2 lignes = 384) doit être lue page par page.
  const fetchAllRecipeRows = async (): Promise<Record<string, unknown>[]> => {
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= 20; page++) {
      const res = (await katanaFetch(
        `/v1/recipes?product_id=${productId}&limit=250&page=${page}`,
        { method: "GET" }
      )) as { data?: Record<string, unknown>[] };
      const batch = res?.data ?? [];
      rows.push(...batch);
      if (batch.length < 250) break;
    }
    return rows;
  };
  const [productRes, allRows] = await Promise.all([
    katanaFetch(`/v1/products/${productId}`, { method: "GET" }) as Promise<Record<string, unknown>>,
    fetchAllRecipeRows(),
  ]);

  const productName = ((productRes as Record<string, unknown>).name as string) ?? "";

  // 3. Keep only rows for our specific variant
  const variantRows = allRows.filter(
    (row) => Number(row.product_variant_id) === katanaVariantId
  );

  if (!variantRows.length) return null;

  // 4. Fetch each ingredient variant → then its material/product for name + supplier
  const ingredients = await Promise.all(
    variantRows.map(async (row): Promise<KatanaRecipeIngredientWithSupplier> => {
      const ingredientVariantId = row.ingredient_variant_id as number;
      const quantity = (row.quantity as number) ?? 1;

      let name = "";
      let sku: string | null = null;
      let supplier: KatanaSupplier | null = null;

      try {
        const ingVariant = (await katanaFetch(
          `/v1/variants/${ingredientVariantId}`,
          { method: "GET" }
        )) as Record<string, unknown>;

        sku = (ingVariant.sku as string | null) ?? null;

        const materialId = ingVariant.material_id as number | null;
        const ingProductId = ingVariant.product_id as number | null;

        // Price is on the variant, not the material
        const rawPrice = ingVariant.purchase_price;
        const purchasePrice: number | null =
          rawPrice != null && !isNaN(Number(rawPrice)) ? Number(rawPrice) : null;

        if (materialId) {
          // Purchased material → fetch for name + supplier
          const mat = (await katanaFetch(`/v1/materials/${materialId}`, {
            method: "GET",
          })) as Record<string, unknown>;

          name = (mat.name as string) ?? "";

          const supplierId = mat.default_supplier_id as number | null;
          if (supplierId) {
            const supName = await getSupplierName(supplierId);
            if (supName) supplier = { id: supplierId, name: supName };
          }
        } else if (ingProductId) {
          // Sub-assembly product
          const subProd = (await katanaFetch(`/v1/products/${ingProductId}`, {
            method: "GET",
          })) as Record<string, unknown>;
          name = (subProd.name as string) ?? "";
        }

        // Fallback to variant name
        if (!name && ingVariant.name) name = ingVariant.name as string;

        return { id: ingredientVariantId, name, sku, quantity, unit: null, supplier, purchasePrice };
      } catch {
        // Non-critical — ingredient without details
      }

      return { id: ingredientVariantId, name, sku, quantity, unit: null, supplier, purchasePrice: null };
    })
  );

  return {
    id: productId,
    name: productName,
    sku: shopifyVariantSku,
    ingredients,
  };
}

function buildPoResult(
  po: Record<string, unknown>,
  supplierId: number,
  supplierName: string
): KatanaPurchaseOrder {
  const poId = po.id as number;
  const rows = (po.purchase_order_rows as Record<string, unknown>[]) ?? [];

  const poRows: KatanaPurchaseOrderRow[] = rows.map((row) => ({
    id: row.id as string,
    variantId: row.variant_id as number,
    variantSku: null,
    variantName: "",
    quantity: (row.quantity as number) ?? 0,
    receivedQuantity: (row.received_quantity as number) ?? 0,
  }));

  return {
    id: poId,
    number: (po.order_no ?? String(poId)) as string,
    supplierId,
    supplierName,
    status: (po.status as string) ?? "NOT_RECEIVED",
    estimatedDelivery: (po.expected_arrival_date as string | null) ?? null,
    rows: poRows,
  };
}

/** Un bon de commande par son numéro (ex. « ICE-20260905-013V ») : statut, date, arrivée prévue. */
/** Prochaine arrivée À VENIR de chaque pièce dans les bons Icelea ouverts (tous, reliquats compris).
 *  Ligne pas encore reçue ; date de la ligne, sinon date prévue du bon ; une date passée ne compte pas.
 *  Décision Philippe 03.11.2026 : l'étiquette de la commande peut pointer vers un vieux bon dont la
 *  date est dépassée (8 bons au 03.11) alors que la pièce figure aussi sur un bon plus récent. */
export async function prochainesArriveesIcelea(variantIds: number[]): Promise<Map<number, { date: string; po: string }>> {
  const auj = new Date().toISOString().slice(0, 10);
  const out = new Map<number, { date: string; po: string }>();
  const voulu = new Set(variantIds);
  for (const po of await fetchAllOpenPos()) {
    const no = String(po.order_no ?? "");
    if (!no.startsWith("ICE")) continue;
    for (const r of (po.purchase_order_rows as Record<string, unknown>[]) ?? []) {
      const v = Number(r.variant_id);
      if (!voulu.has(v) || r.received_date) continue;
      const d = String(r.arrival_date ?? po.expected_arrival_date ?? "").slice(0, 10);
      if (!d || d < auj) continue;
      const deja = out.get(v);
      if (!deja || d < deja.date) out.set(v, { date: d, po: no });
    }
  }
  return out;
}

export async function getPurchaseOrderByNo(orderNo: string): Promise<{ status: string; creeLe: string | null; arriveePrevue: string | null; lignes: { variantId: number; recue: boolean; arrivee: string | null }[] } | null> {
  const j = await katanaFetch(`/v1/purchase_orders?order_no=${encodeURIComponent(orderNo)}&limit=1`, { method: "GET" }) as { data?: Record<string, unknown>[] };
  const po = (j?.data ?? [])[0];
  if (!po) return null;
  return {
    status: String(po.status ?? ""),
    creeLe: po.order_created_date ? String(po.order_created_date).slice(0, 10) : null,
    arriveePrevue: po.expected_arrival_date ? String(po.expected_arrival_date).slice(0, 10) : null,
    // lignes du bon : Katana pousse la date du bon à la plus tardive de ses lignes → pour une pièce
    // précise, c'est la date de SA ligne qui compte (03.12.2026, mise à jour Icelea ligne par ligne)
    lignes: ((po.purchase_order_rows as Record<string, unknown>[]) ?? []).map((r) => ({
      variantId: Number(r.variant_id), recue: !!r.received_date,
      arrivee: r.arrival_date ? String(r.arrival_date).slice(0, 10) : null })),
  };
}

async function fetchAllOpenPos(): Promise<Record<string, unknown>[]> {
  if (openPosCache && Date.now() < openPosCache.expiresAt) {
    return openPosCache.value;
  }
  const [notReceived, partiallyReceived] = await Promise.all([
    katanaFetch(`/v1/purchase_orders?status=NOT_RECEIVED&limit=100`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
    katanaFetch(`/v1/purchase_orders?status=PARTIALLY_RECEIVED&limit=100`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
  ]);
  const pos = [
    ...(notReceived?.data ?? []),
    ...(partiallyReceived?.data ?? []),
  ];
  openPosCache = { value: pos, expiresAt: Date.now() + OPEN_POS_CACHE_TTL_MS };
  return pos;
}

// Find the first open PO that contains any of the given ingredient variant IDs.
// Works even when materials have no default_supplier_id set in Katana.
export async function getOpenPurchaseOrderForVariants(
  ingredientVariantIds: number[],
  afterDate?: string // only consider POs created after this ISO date (e.g. order.createdAt)
): Promise<KatanaPurchaseOrder | null> {
  if (!ingredientVariantIds.length) return null;

  const pos = await fetchAllOpenPos();

  // Sort by estimated delivery ascending — prefer earliest delivery date
  const sorted = [...pos].sort((a, b) => {
    const dA = (a.expected_arrival_date as string | null) ?? "";
    const dB = (b.expected_arrival_date as string | null) ?? "";
    return dA.localeCompare(dB);
  });

  for (const po of sorted) {
    if (afterDate) {
      const poCreatedAt = (po.created_at as string | null) ?? "";
      if (poCreatedAt && poCreatedAt <= afterDate) continue;
    }

    const rows = (po.purchase_order_rows as Record<string, unknown>[]) ?? [];
    const hasMatch = rows.some((row) =>
      ingredientVariantIds.includes(row.variant_id as number)
    );

    if (hasMatch) {
      const supplierId = po.supplier_id as number;
      const supplierName = await getSupplierName(supplierId);
      return buildPoResult(po, supplierId, supplierName);
    }
  }

  return null;
}

// Legacy: search by supplier ID (kept for cases where supplier is already known)
export async function getOpenPurchaseOrdersForSupplier(
  supplierId: number,
  materialVariantIds: number[]
): Promise<KatanaPurchaseOrder | null> {
  const [notReceived, partiallyReceived] = await Promise.all([
    katanaFetch(`/v1/purchase_orders?supplier_id=${supplierId}&status=NOT_RECEIVED&limit=50`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
    katanaFetch(`/v1/purchase_orders?supplier_id=${supplierId}&status=PARTIALLY_RECEIVED&limit=50`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
  ]);

  const pos = [
    ...(notReceived?.data ?? []),
    ...(partiallyReceived?.data ?? []),
  ];

  for (const po of pos) {
    const rows = (po.purchase_order_rows as Record<string, unknown>[]) ?? [];
    const hasMatch = rows.some((row) =>
      materialVariantIds.includes(row.variant_id as number)
    );
    if (hasMatch) {
      const supplierName = await getSupplierName(supplierId);
      return buildPoResult(po, supplierId, supplierName);
    }
  }

  return null;
}

export async function getKatanaVariantIdBySku(sku: string): Promise<number | null> {
  const data = (await katanaFetch(
    `/v1/variants?sku=${encodeURIComponent(sku)}&limit=1`,
    { method: "GET" }
  )) as { data?: Record<string, unknown>[] };
  const v = data?.data?.[0];
  return v ? (v.id as number) : null;
}

export async function getKatanaVariantWithPriceBySku(
  sku: string
): Promise<{ id: number; purchasePrice: number | null } | null> {
  const data = (await katanaFetch(
    `/v1/variants?sku=${encodeURIComponent(sku)}&limit=1`,
    { method: "GET" }
  )) as { data?: Record<string, unknown>[] };
  const v = data?.data?.[0];
  if (!v) return null;
  const rawPrice = v.purchase_price;
  const purchasePrice =
    rawPrice != null && !isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
  return { id: v.id as number, purchasePrice };
}

// Résolution GROUPÉE — récupère plusieurs SKU en un seul appel via le filtre sku[]
// (Katana limite à 60 requêtes/minute ; on évite ainsi 1 appel par SKU).
export async function getKatanaVariantsBySkus(
  skus: string[]
): Promise<Map<string, { id: number; purchasePrice: number | null }>> {
  const result = new Map<string, { id: number; purchasePrice: number | null }>();
  const CHUNK = 40;

  for (let i = 0; i < skus.length; i += CHUNK) {
    const batch = skus.slice(i, i + CHUNK);
    const qs = batch.map((s) => `sku[]=${encodeURIComponent(s)}`).join("&");
    const data = (await katanaFetch(`/v1/variants?${qs}&limit=250`, {
      method: "GET",
    })) as { data?: Record<string, unknown>[] };

    for (const v of data?.data ?? []) {
      const sku = v.sku as string | undefined;
      if (!sku) continue;
      const rawPrice = v.purchase_price;
      const purchasePrice =
        rawPrice != null && !isNaN(Number(rawPrice)) ? Number(rawPrice) : null;
      result.set(sku, { id: v.id as number, purchasePrice });
    }
  }

  return result;
}

export async function getVariantStock(variantId: number): Promise<{
  inStock: number;
  committed: number;
  available: number;
  toReceive: number;
}> {
  const data = (await katanaFetch(
    `/v1/inventory?variant_id=${variantId}`,
    { method: "GET" }
  )) as { data?: Record<string, unknown>[] };

  const rows = data?.data ?? [];
  // Filter in code to target location — API may ignore location_id param
  const row = rows.find((r) => Number(r.location_id) === DEFAULT_LOCATION_ID) ?? rows[0];
  if (!row) return { inStock: 0, committed: 0, available: 0, toReceive: 0 };

  const inStock = Number(row.quantity_in_stock ?? 0);
  const toReceive = Number(row.quantity_expected ?? 0);

  return { inStock, committed: 0, available: inStock, toReceive };
}

export async function getKatanaVariantByBarcode(barcode: string): Promise<{
  id: number;
  sku: string | null;
  name: string;
}> {
  const data = (await katanaFetch(
    `/v1/variants?internal_barcode=${encodeURIComponent(barcode)}`,
    { method: "GET" }
  )) as { data?: KatanaVariant[] };

  if (!data?.data?.length) {
    throw new Error(`Barcode introuvable dans Katana: ${barcode}`);
  }

  const variant = data.data[0];
  const name = await resolveVariantLabel(variant);
  return { id: variant.id, sku: variant.sku ?? null, name };
}

export async function createKatanaPOWithRows(
  supplierId: number,
  rows: { variantId: number; quantity: number; pricePerUnit: number }[],
  expectedArrival?: string | null,
  orderPrefix = "ICE",
  note?: string | null
): Promise<{ id: number; number: string; deliveryDate: string | null }> {
  // Find 0% tax rate (imports) — fallback to default, then first available
  const taxData = (await katanaFetch("/v1/tax_rates?limit=50", { method: "GET" })) as {
    data?: { id: number; name: string; rate?: number | null; percentage?: number; is_default?: boolean; is_default_purchases?: boolean }[];
  };
  const taxRates = taxData?.data ?? [];
  const taxRate =
    taxRates.find((t) => t.rate === null || (t.name as string)?.toLowerCase().includes("no tax")) ??
    taxRates.find((t) => t.is_default_purchases) ??
    taxRates[0];
  if (!taxRate) throw new Error("Aucun taux de taxe configuré dans Katana");

  const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  const payload: Record<string, unknown> = {
    supplier_id: supplierId,
    order_no: `${orderPrefix}-${ts}-${rand}`,
    location_id: DEFAULT_LOCATION_ID,
    ...(expectedArrival ? { expected_arrival_date: expectedArrival } : {}),
    ...(note ? { additional_info: note } : {}),
    purchase_order_rows: rows.map((r) => ({
      variant_id: r.variantId,
      quantity: r.quantity,
      price_per_unit: r.pricePerUnit,
      tax_rate_id: taxRate.id,
    })),
  };
  const result = (await katanaFetch("/v1/purchase_orders", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as Record<string, unknown>;

  const poId = result.id as number;

  // Katana ignores expected_arrival_date on POST — update it with a PATCH.
  // Field name is arrivalDate, format is ISO 8601 datetime.
  if (expectedArrival) {
    await katanaFetch(`/v1/purchase_orders/${poId}`, {
      method: "PATCH",
      body: JSON.stringify({ expected_arrival_date: `${expectedArrival}T00:00:00.000Z` }),
    });
  }

  const katanaDate = result.expected_arrival_date as string | null | undefined;
  return {
    id: poId,
    number: (result.order_no ?? String(poId)) as string,
    deliveryDate: expectedArrival ?? katanaDate ?? null,
  };
}

// Liste les bons de commande ouverts d'un fournisseur (non reçus + partiellement reçus),
// les plus récents d'abord. Pour choisir le PO de réassort à compléter au scan.
export async function listOpenPOsForSupplier(
  supplierId: number
): Promise<{ id: number; orderNo: string; rowCount: number; createdDate: string | null }[]> {
  const [notReceived, partiallyReceived] = await Promise.all([
    katanaFetch(`/v1/purchase_orders?supplier_id=${supplierId}&status=NOT_RECEIVED&limit=100`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
    katanaFetch(`/v1/purchase_orders?supplier_id=${supplierId}&status=PARTIALLY_RECEIVED&limit=100`, { method: "GET" }) as Promise<{ data?: Record<string, unknown>[] }>,
  ]);
  const all = [...(notReceived?.data ?? []), ...(partiallyReceived?.data ?? [])];
  return all
    .map((po) => ({
      id: po.id as number,
      orderNo: (po.order_no ?? String(po.id)) as string,
      rowCount: ((po.purchase_order_rows as unknown[]) ?? []).length,
      createdDate: (po.order_created_date ?? po.created_at ?? null) as string | null,
    }))
    .sort((a, b) => (b.createdDate ?? "").localeCompare(a.createdDate ?? ""));
}

// Fusionne des lignes dans un bon de commande existant :
//   - si la matière (variant) y est déjà → on ADDITIONNE la quantité
//   - sinon → on ajoute une nouvelle ligne
export async function mergeRowsIntoPO(
  poId: number,
  rows: { variantId: number; quantity: number; pricePerUnit: number }[]
): Promise<{ id: number; poNumber: string; deliveryDate: string | null; increased: number; added: number }> {
  // 1. Charger le PO + ses lignes existantes
  const po = (await katanaFetch(`/v1/purchase_orders/${poId}`, { method: "GET" })) as Record<string, unknown>;
  const existingRows = (po.purchase_order_rows as Record<string, unknown>[]) ?? [];
  const rowByVariant = new Map<number, { id: number; quantity: number }>();
  for (const r of existingRows) {
    rowByVariant.set(r.variant_id as number, { id: r.id as number, quantity: Number(r.quantity ?? 0) });
  }

  // 2. Taux de taxe 0% (comme à la création) pour les nouvelles lignes
  const taxData = (await katanaFetch("/v1/tax_rates?limit=50", { method: "GET" })) as {
    data?: { id: number; name: string; rate?: number | null; is_default_purchases?: boolean }[];
  };
  const taxRates = taxData?.data ?? [];
  const taxRate =
    taxRates.find((t) => t.rate === null || (t.name as string)?.toLowerCase().includes("no tax")) ??
    taxRates.find((t) => t.is_default_purchases) ??
    taxRates[0];
  if (!taxRate) throw new Error("Aucun taux de taxe configuré dans Katana");

  let increased = 0;
  let added = 0;

  // 3. Pour chaque article scanné : additionner si présent, sinon ajouter
  for (const row of rows) {
    const existing = rowByVariant.get(row.variantId);
    if (existing) {
      await katanaFetch(`/v1/purchase_order_rows/${existing.id}`, {
        method: "PATCH",
        body: JSON.stringify({ quantity: existing.quantity + row.quantity }),
      });
      increased++;
    } else {
      await katanaFetch(`/v1/purchase_order_rows`, {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: poId,
          variant_id: row.variantId,
          quantity: row.quantity,
          price_per_unit: row.pricePerUnit,
          tax_rate_id: taxRate.id,
        }),
      });
      added++;
    }
  }

  return {
    id: poId,
    poNumber: (po.order_no ?? String(poId)) as string,
    deliveryDate: (po.expected_arrival_date ?? null) as string | null,
    increased,
    added,
  };
}

export async function checkKatanaVariants(
  skus: string[]
): Promise<{ sku: string; exists: boolean; katanaId?: number; katanaProductId?: number; configMissing?: boolean }[]> {
  return Promise.all(
    skus.map(async (sku) => {
      try {
        const data = (await katanaFetch(
          `/v1/variants?sku=${encodeURIComponent(sku)}&limit=1`,
          { method: "GET" }
        )) as { data?: { id: number; product_id?: number; config_attributes?: unknown[] }[] };
        const v = data?.data?.[0];
        if (v) return {
          sku,
          exists: true,
          katanaId: v.id,
          katanaProductId: v.product_id ?? undefined,
          configMissing: (v.config_attributes ?? []).length === 0,
        };
        return { sku, exists: false };
      } catch {
        return { sku, exists: false };
      }
    })
  );
}

export async function ensureKatanaVariantsExist(
  productTitle: string,
  missingVariants: { sku: string; variantName: string; options?: Record<string, string> }[],
  katanaProductId?: number
): Promise<{ sku: string; created: boolean; error?: string }[]> {
  if (!missingVariants.length) return [];

  const results: { sku: string; created: boolean; error?: string }[] = [];

  // Prefer known product ID (from existing variants) over name search
  let productId = katanaProductId;

  if (!productId) {
    const searchData = (await katanaFetch(
      `/v1/products?search=${encodeURIComponent(productTitle)}&limit=20`,
      { method: "GET" }
    )) as { data?: { id: number; name: string }[] };

    const exactMatch = (searchData?.data ?? []).find(
      (p) => p.name.toLowerCase().trim() === productTitle.toLowerCase().trim()
    );
    productId = exactMatch?.id;
  }

  if (productId) {
    // Fetch product configs once to build config_attributes for each variant
    let katanaConfigs: { name: string }[] = [];
    try {
      const productData = (await katanaFetch(`/v1/products/${productId}`, { method: "GET" })) as {
        configs?: { id: number; name: string; values: string[] }[];
      };
      katanaConfigs = productData?.configs ?? [];
    } catch { /* proceed without configs */ }

    for (const v of missingVariants) {
      try {
        const config_attributes = katanaConfigs
          .filter((c) => v.options?.[c.name] !== undefined)
          .map((c) => ({ config_name: c.name, config_value: v.options![c.name] }));

        await katanaFetch("/v1/variants", {
          method: "POST",
          body: JSON.stringify({
            product_id: productId,
            sku: v.sku,
            ...(config_attributes.length ? { config_attributes } : {}),
          }),
        });
        results.push({ sku: v.sku, created: true });
      } catch (e) {
        results.push({ sku: v.sku, created: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
  } else {
    // No product in Katana at all — create it with all missing variants
    try {
      await katanaFetch("/v1/products", {
        method: "POST",
        body: JSON.stringify({
          name: productTitle,
          is_sellable: true,
          variants: missingVariants.map((v) => ({ sku: v.sku })),
        }),
      });
      for (const v of missingVariants) results.push({ sku: v.sku, created: true });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      for (const v of missingVariants) results.push({ sku: v.sku, created: false, error: msg });
    }
  }

  return results;
}

export async function fixKatanaVariantConfigs(
  katanaProductId: number,
  variants: { katanaId: number; sku: string; options: Record<string, string> }[]
): Promise<{ sku: string; fixed: boolean; error?: string }[]> {
  if (!variants.length) return [];

  let katanaConfigs: { name: string }[] = [];
  try {
    const productData = (await katanaFetch(`/v1/products/${katanaProductId}`, { method: "GET" })) as {
      configs?: { id: number; name: string; values: string[] }[];
    };
    katanaConfigs = productData?.configs ?? [];
  } catch { /* proceed without configs */ }

  return Promise.all(
    variants.map(async (v) => {
      try {
        const config_attributes = katanaConfigs
          .filter((c) => v.options[c.name] !== undefined)
          .map((c) => ({ config_name: c.name, config_value: v.options[c.name] }));

        await katanaFetch(`/v1/variants/${v.katanaId}`, {
          method: "PATCH",
          body: JSON.stringify({ config_attributes }),
        });
        return { sku: v.sku, fixed: true };
      } catch (e) {
        return { sku: v.sku, fixed: false, error: e instanceof Error ? e.message : String(e) };
      }
    })
  );
}

export async function pushRecipesToKatana(
  katanaProductId: number,
  rows: { productVariantId: number; ingredientVariantId: number; quantity: number }[]
): Promise<{ created: number; skipped: number; errors: string[] }> {
  if (!rows.length) return { created: 0, skipped: 0, errors: [] };

  // Fetch existing recipes to avoid duplicates
  const existing = (await katanaFetch(
    `/v1/recipes?product_id=${katanaProductId}&limit=500`,
    { method: "GET" }
  )) as { data?: { product_variant_id: number; ingredient_variant_id: number }[] };

  const existingKeys = new Set(
    (existing?.data ?? []).map((r) => `${r.product_variant_id}-${r.ingredient_variant_id}`)
  );

  const newRows = rows.filter((r) => !existingKeys.has(`${r.productVariantId}-${r.ingredientVariantId}`));
  const skipped = rows.length - newRows.length;

  if (!newRows.length) return { created: 0, skipped, errors: [] };

  const BATCH = 150;
  const errors: string[] = [];
  let created = 0;

  for (let i = 0; i < newRows.length; i += BATCH) {
    const batch = newRows.slice(i, i + BATCH);
    try {
      await katanaFetch("/v1/recipes", {
        method: "POST",
        body: JSON.stringify({
          rows: batch.map((r) => ({
            product_variant_id: r.productVariantId,
            ingredient_variant_id: r.ingredientVariantId,
            quantity: r.quantity,
          })),
        }),
      });
      created += batch.length;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }

  return { created, skipped, errors };
}

export async function sendStockMovementToKatana(input: KatanaMovementInput) {
  const variant = await findVariantByBarcode(input.barcode);
  const variantLabel = await resolveVariantLabel(variant);

  const quantitySigned =
    input.direction === "OUT"
      ? -Math.abs(input.quantity)
      : Math.abs(input.quantity);

  const stockAdjustment = await createStockAdjustment({
    variantId: variant.id,
    quantity: quantitySigned,
  });

  return {
    success: true,
    barcode: input.barcode,
    variant_id: variant.id,
    variant_name: variantLabel,
    quantity: quantitySigned,
    katana_response: stockAdjustment,
  };
}
// ── Recherche d'une pièce Technocut / Vacor / Positive Coating par nom ou code matière ──
// Utilisée par l'écran « Commande Technocut · Vacor · Positive Coating » quand l'article scanné
// n'est pas trouvé ou que sa recette ne contient pas la pièce : on choisit la pièce à la main.
type TreatmentMaterialVariant = { variantId: number; name: string; sku: string | null; purchasePrice: number; supplierId: number };
const treatmentMaterialsCache = new Map<number, CacheEntry<TreatmentMaterialVariant[]>>();

async function materialsOfSupplier(supplierId: number): Promise<TreatmentMaterialVariant[]> {
  const hit = treatmentMaterialsCache.get(supplierId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const out: TreatmentMaterialVariant[] = [];
  for (let page = 1; page <= 20; page++) {
    const data = (await katanaFetch(
      `/v1/materials?default_supplier_id=${supplierId}&include_deleted=false&limit=250&page=${page}`,
      { method: "GET" }
    )) as { data?: Record<string, unknown>[] };
    const mats = data?.data ?? [];
    for (const m of mats) {
      if (m.archived_at || m.deleted_at) continue;
      for (const v of (m.variants as Record<string, unknown>[]) ?? []) {
        const price = Number(v.purchase_price);
        out.push({
          variantId: v.id as number,
          name: (m.name as string) ?? "",
          sku: (v.sku as string | null) ?? null,
          purchasePrice: isNaN(price) ? 0 : price,
          supplierId,
        });
      }
    }
    if (mats.length < 250) break;
  }
  treatmentMaterialsCache.set(supplierId, { value: out, expiresAt: Date.now() + 10 * 60 * 1000 });
  return out;
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export async function searchTreatmentMaterials(query: string, supplierIds: number[], limit = 40): Promise<TreatmentMaterialVariant[]> {
  const words = norm(query).split(/[\s,]+/).filter(Boolean);
  if (!words.length) return [];
  const all = (await Promise.all(supplierIds.map(materialsOfSupplier))).flat();
  return all
    .filter((v) => {
      const hay = norm(`${v.name} ${v.sku ?? ""}`);
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => (a.sku ?? "").localeCompare(b.sku ?? "", "fr", { numeric: true }))
    .slice(0, limit);
}

// ── Rassemblement : contenu d'un pack / coffret ───────────────────────────────
// Lit la recette Katana de la variante vendue (référence Shopify = référence Katana)
// et rend une ligne par pièce différente. null si pas de recette.
export type PiecePack = { id: number; nom: string; details: string; quantite: number };

export async function contenuPack(sku: string): Promise<PiecePack[] | null> {
  const v = ((await katanaFetch(`/v1/variants?sku=${encodeURIComponent(sku)}&limit=3`, { method: "GET" })) as { data?: Record<string, unknown>[] })?.data?.[0];
  const productId = v?.product_id as number | undefined;
  if (!v || !productId) return null;
  const lignes: Record<string, unknown>[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = (await katanaFetch(`/v1/recipes?product_id=${productId}&limit=250&page=${page}`, { method: "GET" })) as { data?: Record<string, unknown>[] };
    const lot = res?.data ?? [];
    lignes.push(...lot.filter((r) => Number(r.product_variant_id) === Number(v.id)));
    if (lot.length < 250) break;
  }
  if (!lignes.length) return null;

  // Une ligne par pièce + note (ex. 3 « mini acier » : sablé / rosé / gris perle).
  // Même pièce avec la même note sur plusieurs lignes → additionnée.
  // Identifiant = pièce × 10 + rang de la note (stable tant que la recette ne change pas).
  lignes.sort((a, b) => Number(a.rank ?? 0) - Number(b.rank ?? 0));
  const groupes: { piece: number; note: string; quantite: number; id: number }[] = [];
  const rangNote = new Map<number, string[]>();
  for (const r of lignes) {
    const piece = Number(r.ingredient_variant_id);
    const note = ((r.notes as string | null) ?? "").trim();
    const g = groupes.find((x) => x.piece === piece && x.note === note);
    if (g) { g.quantite += Number(r.quantity) || 1; continue; }
    const notes = rangNote.get(piece) ?? [];
    notes.push(note); rangNote.set(piece, notes);
    groupes.push({ piece, note, quantite: Number(r.quantity) || 1, id: piece * 10 + Math.min(notes.length - 1, 9) });
  }
  const noms = new Map<string, Promise<string>>();
  const nomDe = (cle: string, chemin: string) => {
    if (!noms.has(cle)) noms.set(cle, (katanaFetch(chemin, { method: "GET" }) as Promise<Record<string, unknown>>).then((x) => (x.name as string) ?? "").catch(() => ""));
    return noms.get(cle)!;
  };
  const variantes = new Map<number, Promise<Record<string, unknown>>>();
  const varDe = (id: number) => {
    if (!variantes.has(id)) variantes.set(id, katanaFetch(`/v1/variants/${id}`, { method: "GET" }) as Promise<Record<string, unknown>>);
    return variantes.get(id)!;
  };
  return Promise.all(
    groupes.map(async ({ piece, note, quantite, id }) => {
      try {
        const iv = await varDe(piece);
        const matId = iv.material_id as number | null, prodId = iv.product_id as number | null;
        const nom = matId ? await nomDe(`m${matId}`, `/v1/materials/${matId}`)
          : prodId ? await nomDe(`p${prodId}`, `/v1/products/${prodId}`) : "";
        const attrs = ((iv.config_attributes as { config_name: string; config_value: string }[] | undefined) ?? [])
          .map((a) => (a.config_name.toLowerCase() === "taille" ? `taille ${a.config_value}` : a.config_value));
        return { id, nom: note ? `${nom || (iv.sku as string)} — ${note}` : (nom || (iv.sku as string) || `pièce ${piece}`), details: attrs.join(" · "), quantite };
      } catch {
        return { id, nom: note ? `pièce ${piece} — ${note}` : `pièce ${piece}`, details: "", quantite };
      }
    }),
  );
}

// ── Contrôle d'une commande Icelea (05.12.2026) ─────────────────────────────
// Bons Icelea récents (tous états) pour choisir celui qu'on recontrôle.
export async function listRecentIceleaPOs(
  supplierId = 755704,
  limit = 40
): Promise<{ id: number; orderNo: string; status: string; rowCount: number; createdDate: string | null }[]> {
  const j = (await katanaFetch(`/v1/purchase_orders?supplier_id=${supplierId}&limit=${limit}`, { method: "GET" })) as {
    data?: Record<string, unknown>[];
  };
  return (j?.data ?? [])
    .map((po) => ({
      id: po.id as number,
      orderNo: String(po.order_no ?? po.id),
      status: String(po.status ?? ""),
      rowCount: ((po.purchase_order_rows as unknown[]) ?? []).length,
      createdDate: (po.order_created_date ?? po.created_at ?? null) as string | null,
    }))
    .sort((a, b) => (b.createdDate ?? "").localeCompare(a.createdDate ?? ""));
}

export type LigneControle = { variantId: number; sku: string | null; name: string; quantity: number };

// Un bon (par id ou par n°) avec ses lignes regroupées par pièce et nommées
// « matière / taille » comme dans Katana.
export async function getPOForControl(
  ref: { id?: number; orderNo?: string }
): Promise<{ id: number; orderNo: string; status: string; createdDate: string | null; rows: LigneControle[] } | null> {
  let po: Record<string, unknown> | undefined;
  if (ref.id) {
    po = (await katanaFetch(`/v1/purchase_orders/${ref.id}`, { method: "GET" })) as Record<string, unknown>;
  } else if (ref.orderNo) {
    const j = (await katanaFetch(`/v1/purchase_orders?order_no=${encodeURIComponent(ref.orderNo)}&limit=1`, {
      method: "GET",
    })) as { data?: Record<string, unknown>[] };
    po = (j?.data ?? [])[0];
  }
  if (!po || !po.id) return null;

  const qte = new Map<number, number>();
  for (const r of (po.purchase_order_rows as Record<string, unknown>[]) ?? []) {
    const v = Number(r.variant_id);
    qte.set(v, (qte.get(v) ?? 0) + Number(r.quantity ?? 0));
  }
  const ids = [...qte.keys()];

  // Pièces par paquets de 50, puis noms des matières / produits
  const variantes: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const q = ids.slice(i, i + 50).map((id) => `ids=${id}`).join("&");
    const j = (await katanaFetch(`/v1/variants?${q}&limit=50`, { method: "GET" })) as { data?: Record<string, unknown>[] };
    variantes.push(...(j?.data ?? []));
  }
  const noms = new Map<string, string>();
  for (const [type, champ] of [["materials", "material_id"], ["products", "product_id"]] as const) {
    const parents = [...new Set(variantes.map((v) => v[champ]).filter(Boolean).map(Number))];
    for (let i = 0; i < parents.length; i += 50) {
      const q = parents.slice(i, i + 50).map((id) => `ids=${id}`).join("&");
      const j = (await katanaFetch(`/v1/${type}?${q}&limit=50`, { method: "GET" })) as { data?: Record<string, unknown>[] };
      for (const m of j?.data ?? []) noms.set(`${champ}:${m.id}`, String(m.name ?? ""));
    }
  }
  const parVariante = new Map(variantes.map((v) => [Number(v.id), v]));
  const rows: LigneControle[] = ids.map((id) => {
    const v = parVariante.get(id);
    const parent = v
      ? noms.get(v.material_id ? `material_id:${v.material_id}` : `product_id:${v.product_id}`) ?? ""
      : "";
    const valeurs = ((v?.config_attributes as { config_value?: string }[]) ?? [])
      .map((a) => a.config_value)
      .filter(Boolean);
    return {
      variantId: id,
      sku: (v?.sku as string | null) ?? null,
      name: [parent || (v?.sku as string) || `Pièce ${id}`, ...valeurs].join(" / "),
      quantity: qte.get(id) ?? 0,
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, "fr"));
  return {
    id: po.id as number,
    orderNo: String(po.order_no ?? po.id),
    status: String(po.status ?? ""),
    createdDate: (po.order_created_date ?? po.created_at ?? null) as string | null,
    rows,
  };
}

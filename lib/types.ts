export type Direction = "IN" | "OUT";

export type ScanRequest = {
  sku: string;
  direction: Direction;
  sessionId?: string | null;
  deviceName?: string | null;
};

export type ScanApiResponse = {
  ok: boolean;
  sku?: string;
  direction?: Direction;
  eventId?: string;
  variantName?: string;
  error?: string;
  details?: unknown;
};

export type KatanaRecipeIngredient = {
  id: number;
  name: string;
  sku: string | null;
  quantity: number;
  unit: string | null;
};

export type KatanaRecipe = {
  id: number;
  name: string;
  sku: string | null;
  ingredients: KatanaRecipeIngredient[];
};

export type RecipesApiResponse = {
  ok: boolean;
  count?: number;
  items?: KatanaRecipe[];
  error?: string;
};

export type KatanaSupplier = {
  id: number;
  name: string;
};

export type KatanaRecipeIngredientWithSupplier = KatanaRecipeIngredient & {
  supplier: KatanaSupplier | null;
  purchasePrice: number | null;
  stock?: number | null; // stock du tiroir (atelier), lu au scan rupture
};

export type ShopifyVariantInfo = {
  variantId: number;
  productId: number;
  productTitle: string;
  variantTitle: string;
  sku: string;
};

export type RecipeLookupResult = {
  shopify: ShopifyVariantInfo;
  recipe: {
    id: number;
    name: string;
    sku: string | null;
    ingredients: KatanaRecipeIngredientWithSupplier[];
  } | null;
};

export type RecipeLookupApiResponse = {
  ok: boolean;
  result?: RecipeLookupResult;
  error?: string;
};

export type ShopifyCustomer = {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  locale: string; // e.g. "fr", "de", "en" — valeur retenue (profil, sinon repli)
  /** Langue du PROFIL client Shopify ("recevra les notifications en X"). null si le
   *  client n'en a aucune — dans ce cas seulement, un repli est legitime. */
  localeFromProfile: string | null;
};

export type ShopifyOrderLineItem = {
  id: number;
  productId: number;
  variantId: number;
  title: string;
  sku: string;
  quantity: number;
};

export type ShopifyOrder = {
  id: number;
  name: string; // e.g. "#12345"
  createdAt: string; // ISO date
  customer: ShopifyCustomer;
  lineItems: ShopifyOrderLineItem[];
};

export type KatanaPurchaseOrderRow = {
  id: string;
  variantId: number;
  variantSku: string | null;
  variantName: string;
  quantity: number;
  receivedQuantity: number;
};

export type KatanaPurchaseOrder = {
  id: number;
  number: string;
  supplierId: number;
  supplierName: string;
  status: string;
  estimatedDelivery: string | null; // ISO date
  rows: KatanaPurchaseOrderRow[];
};

export type BackorderEmailDraft = {
  subject: string;
  greeting: string;
  body: string;
  sign_off: string;
};

export type BackorderAnalysis = {
  order: ShopifyOrder;
  product: ShopifyVariantInfo;
  materials: KatanaRecipeIngredientWithSupplier[];
  purchaseOrder: KatanaPurchaseOrder | null;
  estimatedDelivery: string | null;
  leadTimeMin: number | null;
  leadTimeMax: number | null;
  tagOnly: boolean; // true when no ingredients found — tag Shopify but no email
  supplierName?: string | null; // used to select email template (Icelea vs others)
  emailDraft: BackorderEmailDraft | null;
  followUpEmailDraft: BackorderEmailDraft | null; // generated when lead time > 12 days
};

export type BackorderApiResponse = {
  ok: boolean;
  result?: BackorderAnalysis;
  error?: string;
};

export type ProductionStep = {
  id: number;
  name: string;
  name_de: string | null;
  name_en: string | null;
  step_key: string;
  description: string | null;
  description_de: string | null;
  description_en: string | null;
  lead_time_min: number | null;
  lead_time_max: number | null;
  lead_time_unit: "hours" | "days";
  sort_order: number;
  send_klaviyo: boolean;
  updated_at: string | null;
};

export type ProductionDirection = "IN" | "OUT";

export type ProductionAnalysis = {
  order: ShopifyOrder;
  product?: ShopifyVariantInfo;
  step: ProductionStep;
  direction: ProductionDirection;
  emailDraft: string | null;
};

export type ProductionNotifyApiResponse = {
  ok: boolean;
  result?: ProductionAnalysis;
  error?: string;
};

export type FulfillmentStatus = "fulfilled" | "unfulfilled" | "partial" | "restocked";

export type FulfillmentLineItemData = {
  lineItemId: number;
  productId: number;
  title: string;
  quantity: number;
  fulfilledQuantity: number;
  sku: string;
  variantTitle: string;
  fulfillmentStatus: FulfillmentStatus;
  fulfillmentId: number | null;
  /** Atelier dont le bon porte cet article (picking, picking-base, sertissage, perso…) ; null si retiré de la commande */
  atelier?: string | null;
  /** Choix de la cliente notés sur la ligne (ex. « Couleur 1 : noir ») */
  proprietes?: { name: string; value: string }[];
};

/** Un bon imprimé par l'outil d'impression : atelier + nombre de bons */
export type EtapeAtelier = { atelier: string; bons: number };

export type OrderFulfillmentData = {
  orderId: number;
  orderName: string;
  tags: string[];
  lineItems: FulfillmentLineItemData[];
  /** Bons que l'outil d'impression sort pour cette commande (même calcul que le Mac de l'atelier) */
  etapes?: EtapeAtelier[];
  /** true si l'imprimante a confirmé la sortie des bons (étiquette « printed ») */
  imprimee?: boolean;
  /** Zones de production scannées (écran Production du scanner : tags ETAPE-in/out-JJMMAA-HHhMM) */
  zones?: ZoneProduction[];
};

export type ZoneProduction = {
  stepKey: string;
  nom: string;
  /** dernier scan de la zone : "in" = la commande y est encore, "out" = elle en est sortie */
  statut: "in" | "out";
  /** date et heure du dernier scan, telles qu'écrites dans le tag (JJ.MM HHhMM) */
  quand: string;
  /** nombre total de scans entrée/sortie sur cette zone */
  scans: number;
};

// Runtime settings, read from the environment. Every value has a safe default
// except secrets, which stay unset until the operator provides them.
export const PUBLIC_URL = process.env.PUBLIC_URL ?? "https://pay.adelanto.space";
export const PORT = Number(process.env.PORT ?? 8805);

/** Textile partner key (tx_live_…). Without it, firm quotes need a TakerControl signature. */
export const textileApiKey = (): string | undefined => process.env.TEXTILE_API_KEY || undefined;

/** RPC the browser uses for reads and receipts (the wallet signs and sends). */
export const PUBLIC_RPC = process.env.PUBLIC_RPC ?? "https://forno.celo.org";

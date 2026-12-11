import "server-only";
import { createTypeSafeJevClient } from "@/adapters/llm/typesafe-jev";
/** Only the preview owner's explicitly admitted server token may enable this lane. Never public config. */
export function createWineAdviceProvider(token: string | undefined = process.env.TYPESAFE_API_KEY?.trim() || undefined) { return createTypeSafeJevClient({ token }); }

export function wineAdviceProviderConfigured(){return Boolean(process.env.TYPESAFE_API_KEY?.trim());}

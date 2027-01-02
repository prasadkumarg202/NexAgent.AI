export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}
export const notFound = (what = "That record") => new ApiError(404, "not_found", `${what} was not found.`);
export const forbidden = () => new ApiError(403, "forbidden", "You don't have permission to do that.");
export const conflict = (code: string, message: string) => new ApiError(409, code, message);

/** Turns database guards into messages a person can act on. */
export function fromDb(e: any): ApiError | undefined {
  if (e?.code === "P0001") {
    if (e.message === "customer_limit") return conflict("customer_limit", "Your plan's customer limit is reached. Upgrade the plan to add more customers.");
    if (e.message === "seat_limit") return conflict("seat_limit", "This account's plan has no free seats. Upgrade the plan or remove a team member.");
    if (e.message === "agent_limit") return conflict("agent_limit", "This account's plan has no free agents. Upgrade the plan or delete an agent.");
    if (e.message === "no_consent") return conflict("no_consent", "There is no live consent to call that number. Record it first.");
    if (e.message === "voice_off") return conflict("voice_off", "Turn on voice for this agent first.");
    if (e.message === "outside_hours") return conflict("outside_hours", "It's outside this agent's calling hours.");
    if (e.message === "no_subscription") return conflict("no_subscription", "This agency has no live subscription, so it can't add customers.");
    if (e.message === "too_little") return new ApiError(422, "too_little", "That is less than the amount due.", { amountMinor: "Less than the amount due." });
    if (e.message === "invoice_closed") return conflict("invoice_closed", "This invoice is already paid or cancelled.");
    if (e.message === "window_closed") return conflict("window_closed", "More than 24 hours have passed since this person wrote, so WhatsApp only allows an approved template.");
    if (e.message === "channel_off") return conflict("channel_off", "This channel is turned off or was removed, so nothing can be sent.");
    if (e.message === "message_too_long") return new ApiError(422, "message_too_long", "WhatsApp messages can have up to 4,096 characters.");
    if (e.message === "template_unusable") return conflict("template_unusable", "That template can't be sent. Refresh the templates and fill in every blank.");
    if (e.message === "opted_out") return conflict("opted_out", "This person wrote STOP, so you can't start a message to them.");
    if (e.message === "subject_needed") return new ApiError(422, "subject_needed", "The first email to someone needs a subject.");
    if (e.message === "signups_full") return new ApiError(503, "signups_full", "We can't take new requests right now. Try again in a few days.");
    if (e.message === "last_admin") return conflict("last_admin", "An account needs at least one admin. Make someone else an admin first.");
  }
  if (e?.code === "23505") {
    if (e.constraint === "organizations_slug_key") return new ApiError(409, "slug_taken", "That web address is already used.", { slug: "Already used. Try another." });
    if (e.constraint?.startsWith("payments_")) return conflict("duplicate_payment", "A payment with this reference is already recorded.");
    if (e.constraint === "voice_numbers_live_key") return conflict("number_taken", "That phone number is already in use here.");
    if (e.constraint === "voice_consents_live_key") return conflict("consent_exists", "Consent for that number is already recorded. Withdraw it first to replace it.");
    if (e.constraint === "ai_models_provider_id_model_key") return new ApiError(409, "duplicate", "That model is already in the list.", { model: "Already in the list." });
    if (e.constraint === "custom_domains_one_holder") return conflict("domain_held", "Another account already uses this address. If it's yours, remove the old verification record first, then check again later.");
    if (e.constraint === "custom_domains_one_per_kind") return conflict("domain_kind", "You already have a working address of this kind. Remove it first.");
    if (e.constraint === "channel_connections_live_key") return conflict("already_connected", "This number or mailbox is already connected.");
    return conflict("duplicate", "That already exists.");
  }
  if (e?.code === "42501") return forbidden();
  if (e?.code === "23514") return new ApiError(422, "invalid", "That combination isn't allowed.");
  return undefined;
}

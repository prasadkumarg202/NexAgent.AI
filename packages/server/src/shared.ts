// Validation and types used by both the API and the browser. No server imports here.
import { z } from "zod";
export * from "./shared-chat";
export * from "./shared-voice";

export * from "./agents";
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(254));
const password = z.string().min(12, "Use at least 12 characters.").max(128);
const name = z.string().trim().min(2, "Enter at least 2 characters.").max(120);
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, "Use 3 to 50 lowercase letters, numbers or hyphens.");
const color = z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/, "Use a colour like #1f5fd6.");
const minor = z.int().min(0).max(1_000_000_000_000);
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);
const optionalEmail = z.union([z.literal(""), email]).optional().transform((v) => v || null);

export const ROLES = {
  super_admin: { scope: "platform", name: "Super Admin" },
  agency_admin: { scope: "agency", name: "Agency Admin" },
  agency_employee: { scope: "agency", name: "Agency Employee" },
  customer_admin: { scope: "customer", name: "Customer Admin" },
  customer_employee: { scope: "customer", name: "Customer Employee" },
} as const;
export type RoleKey = keyof typeof ROLES;
export type OrgType = "platform" | "agency" | "customer";
const role = z.enum(Object.keys(ROLES) as [RoleKey, ...RoleKey[]]);
const interval = z.enum(["month", "year"]);
const status = z.enum(["active", "suspended"]);

export const Login = z.object({ email, password: z.string().min(1, "Enter your password.").max(128) });
export const Forgot = z.object({ email, slug: slug.optional() });
export const Reset = z.object({ token: z.string().min(20).max(100), password });
export const AcceptInvite = z.object({ token: z.string().min(20).max(100), fullName: name.optional(), password: z.string().min(1, "Enter a password.").max(128) });
export const ChangePassword = z.object({ current: z.string().min(1, "Enter your current password.").max(128), password });

export const NewAgency = z.object({ name, slug, contactEmail: email, adminEmail: email, planId: z.uuid("Choose a plan."), interval });
export const EditAgency = z.object({ name: name.optional(), status: status.optional(), contactEmail: email.optional(), commissionBps: z.int().min(0).max(10000).optional(), notes: z.string().trim().max(2000).optional() });
export const NewCustomer = z.object({
  name, slug, contactEmail: email, phone: optionalText(30), adminEmail: optionalEmail,
  planId: z.union([z.literal(""), z.uuid()]).optional().transform((v) => v || null), interval,
});
export const EditCustomer = z.object({
  name: name.optional(), status: status.optional(), contactEmail: email.optional(), phone: z.string().trim().max(30).optional(), notes: z.string().trim().max(2000).optional(),
  usageLimits: z.object({ messagesPerMonth: z.int().min(0).optional(), agents: z.int().min(0).optional() }).optional(),
});
export const Invite = z.object({ email, role });
export const EditMember = z.object({ role });

const planFields = {
  name: z.string().trim().min(2, "Enter at least 2 characters.").max(80), description: z.string().trim().max(500),
  monthlyMinor: minor.nullable(), annualMinor: minor.nullable(), setupFeeMinor: minor, trialDays: z.int().min(0).max(90),
  limits: z.object({ customers: z.int().min(0).nullable().optional(), seats: z.int().min(1).nullable().optional(), agents: z.int().min(0).nullable().optional(), messagesPerMonth: z.int().min(0).nullable().optional() }),
};
export const NewPlan = z.object(planFields).refine((p) => p.monthlyMinor !== null || p.annualMinor !== null, { path: ["monthlyMinor"], message: "Set a monthly or an annual price." });
export const EditPlan = z.object({ ...planFields, isActive: z.boolean() }).partial();
export const AssignPlan = z.object({ planId: z.uuid("Choose a plan."), interval });
export const CancelSubscription = z.object({ atPeriodEnd: z.boolean() });
export const OfflinePayment = z.object({ amountMinor: minor.min(1, "Enter the amount received."), reference: z.string().trim().min(3, "Enter the bank or UPI reference.").max(200), paidAt: z.iso.date("Enter the date paid.") });

export const Branding = z.object({
  displayName: z.string().trim().min(2, "Enter at least 2 characters.").max(80), primaryColor: color, secondaryColor: color,
  supportEmail: optionalEmail, emailSenderName: optionalText(80), loginHeading: optionalText(120),
});

export const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
export function money(m: number, currency = "INR") {
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { style: "currency", currency, minimumFractionDigits: m % 100 ? 2 : 0 }).format(m / 100);
}
/** Black or white, whichever reads better on the given colour (WCAG contrast). */
export function textOn(hex: string) {
  const l = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.179 ? "#000000" : "#ffffff";
}

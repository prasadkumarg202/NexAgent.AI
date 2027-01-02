// Validation and types used by both the API and the browser. No server imports here.
import { z } from "zod";
export * from "./shared-chat";
export * from "./shared-channels";
export * from "./shared-voice";
export * from "./shared-crm";
export * from "./shared-workflows";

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
export const SignUp = z.object({ businessName: name, contactName: name, email, phone: optionalText(30), message: optionalText(1000) });
export const SignUpStatus = z.object({ status: z.enum(["pending", "declined"]) });
export const EditAgency = z.object({ name: name.optional(), status: status.optional(), contactEmail: email.optional(), commissionBps: z.int().min(0).max(10000).optional(), notes: z.string().trim().max(2000).optional() });
export const NewCustomer = z.object({
  name, slug, contactEmail: email, phone: optionalText(30), adminEmail: optionalEmail,
  planId: z.union([z.literal(""), z.uuid()]).optional().transform((v) => v || null), interval,
});
export const EditCustomer = z.object({
  name: name.optional(), status: status.optional(), contactEmail: email.optional(), phone: z.string().trim().max(30).optional(), notes: z.string().trim().max(2000).optional(),
  usageLimits: z.object({ messagesPerMonth: z.int().min(0).nullable().optional(), agents: z.int().min(0).nullable().optional() }).optional(),
});
export const Invite = z.object({ email, role });
export const EditMember = z.object({ role });

const rate = minor.max(100_000_000).nullable();
const planFields = {
  name: z.string().trim().min(2, "Enter at least 2 characters.").max(80), description: z.string().trim().max(500),
  monthlyMinor: minor.nullable(), annualMinor: minor.nullable(), setupFeeMinor: minor, trialDays: z.int().min(0).max(90),
  limits: z.object({ customers: z.int().min(0).nullable().optional(), seats: z.int().min(1).nullable().optional(), agents: z.int().min(0).nullable().optional(), messagesPerMonth: z.int().min(0).nullable().optional(), voiceMinutesPerMonth: z.int().min(0).nullable().optional() }),
  /** With a price, the limit above is an included amount. Without one it is a hard stop. */
  rates: z.object({ per100Messages: rate, perVoiceMinute: rate, perExtraAgent: rate, perExtraSeat: rate }).partial(),
  usageBilling: z.enum(["invoice", "credits"]),
};
export const NewPlan = z.object({ ...planFields, rates: planFields.rates.default({}), usageBilling: planFields.usageBilling.default("invoice") }).refine((p) => p.monthlyMinor !== null || p.annualMinor !== null, { path: ["monthlyMinor"], message: "Set a monthly or an annual price." });
export const EditPlan = z.object({ ...planFields, isActive: z.boolean() }).partial();
/** customMinor is a price agreed with this one account, in place of the plan's own. */
export const AssignPlan = z.object({ planId: z.uuid("Choose a plan."), interval, customMinor: minor.nullable().optional() });
export const CancelSubscription = z.object({ atPeriodEnd: z.boolean() });
export const OfflinePayment = z.object({ amountMinor: minor.min(1, "Enter the amount received."), reference: z.string().trim().min(3, "Enter the bank or UPI reference.").max(200), paidAt: z.iso.date("Enter the date paid.") });

export const InvoicePayment = OfflinePayment;
export const VoidInvoice = z.object({ reason: z.string().trim().min(3, "Say why.").max(200) });
export const BuyCredit = z.object({ amountMinor: minor.min(10000, "The smallest amount is ₹100.").max(50_000_000, "The largest amount is ₹5,00,000.") });
export const CreditSettings = z.object({ lowBalanceMinor: minor });
export const BillingProfile = z.object({
  legalName: name.max(160), address: z.string().trim().max(500),
  gstin: z.string().trim().toUpperCase().refine((v) => v === "" || validGstin(v), "This GSTIN isn't valid. Check each character.").transform((v) => v || null),
  stateCode: z.string().trim().refine((v) => v === "" || v in STATES, "Choose a state.").transform((v) => v || null),
  // Left out by an account that only buys, which keeps whatever is saved.
  taxBps: z.int().min(0).max(5000).nullable().transform((v) => v ?? 0).optional(), sacCode: z.string().trim().refine((v) => v === "" || /^\d{4,8}$/.test(v), "Use 4 to 8 digits.").transform((v) => v || null).optional(),
  invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,3}$/, "Use 1 to 3 letters or numbers.").optional(),
}).refine((p) => !p.taxBps || p.gstin, { path: ["taxBps"], message: "Add your GSTIN before charging GST." }).refine((p) => !p.gstin || !p.stateCode || p.gstin.slice(0, 2) === p.stateCode, { path: ["stateCode"], message: "The GSTIN belongs to another state." });
export const Gateway = z.object({
  keyId: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, "A Razorpay key ID starts with rzp_test_ or rzp_live_."),
  keySecret: z.string().trim().min(8, "Paste the key secret.").max(200), webhookSecret: z.string().trim().min(12, "Use at least 12 characters.").max(200),
});
const hostname = z.string().trim().toLowerCase().transform((v) => v.replace(/^https?:\/\//, "").replace(/[/.]+$/, ""))
  .pipe(z.string().max(253).regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "Enter an address like portal.example.com."));
export const NewDomain = z.object({ hostname, kind: z.enum(["portal", "chat"]) });

/** GST state codes. */
export const STATES: Record<string, string> = { "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other territory" };
/** The last character is a check digit, so most typing mistakes are caught. */
export function validGstin(v: string) {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v) || !(v.slice(0, 2) in STATES)) return false;
  const c = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const sum = [...v.slice(0, 14)].reduce((t, ch, i) => { const p = c.indexOf(ch) * (i % 2 ? 2 : 1); return t + Math.floor(p / 36) + (p % 36); }, 0);
  return c[(36 - (sum % 36)) % 36] === v[14];
}

export const Branding = z.object({
  displayName: z.string().trim().min(2, "Enter at least 2 characters.").max(80), primaryColor: color, secondaryColor: color,
  supportEmail: optionalEmail, emailSenderName: optionalText(80), loginHeading: optionalText(120),
});

export const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
export { money } from "./format";
/** Black or white, whichever reads better on the given colour (WCAG contrast). */
export function textOn(hex: string) {
  const l = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.179 ? "#000000" : "#ffffff";
}

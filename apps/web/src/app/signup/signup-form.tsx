"use client";
import Link from "next/link";
import { useState } from "react";
import { Form } from "@/components/form";
export function SignUpForm() {
  const [sent, setSent] = useState(false);
  if (sent) return <div role="status"><h2 className="font-semibold">Request received</h2><p className="mt-1 text-soft">We read every request ourselves. If we can take you on, you&apos;ll get an invitation link to set your password.</p><p className="mt-5"><Link href="/" className="underline">Back to the home page</Link></p></div>;
  return <Form onDone={() => setSent(true)} spec={{ schema: "SignUp", method: "POST", url: "/signup-requests", submit: "Send request", fields: [
    { name: "businessName", label: "Agency or business name", autoComplete: "organization" }, { name: "contactName", label: "Your name", autoComplete: "name" },
    { name: "email", label: "Work email", type: "email", autoComplete: "email", hint: "Your invitation will be for this address." },
    { name: "phone", label: "Phone or WhatsApp", type: "tel", autoComplete: "tel", optional: true }, { name: "message", label: "What do you want to use it for?", type: "textarea", optional: true },
  ] }} />;
}

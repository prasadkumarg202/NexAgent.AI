// Drives the built app in a real browser through the first half of the MVP workflow.
// Run "pnpm build" first. Screenshots land in $SHOTS when it is set.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const PORT = process.env.E2E_PORT ?? "3939", BASE = `http://localhost:${PORT}`, PW = "correct-horse-battery", out = "apps/web/.next/standalone/apps/web", shots = process.env.SHOTS;
cpSync("apps/web/.next/static", `${out}/.next/static`, { recursive: true });
if (shots) mkdirSync(shots, { recursive: true });
const server = spawn(process.execPath, [`${out}/server.js`], { env: { ...process.env, NODE_ENV: "production", PORT, HOSTNAME: "127.0.0.1", APP_URL: BASE, SMTP_URL: "" }, stdio: ["ignore", "ignore", "inherit"] });
let browser;
try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + "/api/v1/health")).ok) break; } catch {} assert(i < 60, "server did not start"); await new Promise((r) => setTimeout(r, 250)); }
  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const problems = [];
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 850 } })).newPage();
    page.on("pageerror", (e) => problems.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) problems.push(m.text()); });
    page.setDefaultTimeout(10_000);
    return page;
  };
  const shot = async (p, name) => { assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`); if (shots) await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
  const go = (p, name) => p.getByRole("button", { name, exact: true }).click();
  const heading = (p, name) => p.getByRole("heading", { level: 1, name }).waitFor();
  const link = async (p) => { const v = await p.getByLabel("Invitation link").inputValue(); await go(p, "Done"); return v; };
  const join = async (url, name) => { const p = await open(); await p.goto(url); assert(!(await p.title()).includes("NexAgent")); await shot(p, "invite"); await p.getByLabel("Your name").fill(name); await p.getByLabel("Password").fill(PW); await go(p, "Join"); return p; };

  const admin = await open();
  await admin.goto(BASE); await shot(admin, "login");
  await admin.getByLabel("Email").fill("root@example.com"); await admin.getByLabel("Password").fill("wrong"); await go(admin, "Sign in");
  await admin.getByText("don't match an account").waitFor();
  await admin.getByLabel("Password").fill(PW); await go(admin, "Sign in"); await heading(admin, "Dashboard");

  const makeAgency = async (name) => {
    await admin.goto(BASE + "/admin/agencies"); await go(admin, "New agency"); await go(admin, "Create agency");
    await admin.getByText("Enter at least 2 characters.").waitFor();
    await admin.getByLabel("Agency name").fill(name); await admin.getByLabel("Contact email").fill(`hello@${name.split(" ")[0].toLowerCase()}.test`); await admin.getByLabel("Admin's email").fill(`owner@${name.split(" ")[0].toLowerCase()}.test`);
    if (name.startsWith("Coastal")) await shot(admin, "admin-new-agency");
    await go(admin, "Create agency");
    return join(await link(admin), `${name.split(" ")[0]} Owner`);
  };
  const agency = await makeAgency("Coastal Automations"), rival = await makeAgency("Rival Bots");
  await heading(agency, "Dashboard"); await agency.getByText("Add your first customer").waitFor(); await shot(agency, "agency-empty");

  await agency.getByRole("link", { name: "Branding" }).click(); await heading(agency, "Branding");
  await agency.getByLabel("Name customers see").fill("Coastal Assist"); await agency.getByLabel("Main colour", { exact: true }).fill("#0b6e5f"); await go(agency, "Save branding"); await agency.getByText("Branding saved").first().waitFor(); await shot(agency, "agency-branding");
  await agency.getByRole("link", { name: "Plans" }).click(); await go(agency, "New plan");
  await agency.getByLabel("Name", { exact: true }).fill("Front desk bot"); await agency.getByLabel("Monthly price (₹)").fill("15,000"); await agency.getByLabel("Free trial (days)").fill("0"); await go(agency, "Create plan");
  await agency.getByText("₹15,000").waitFor();
  await agency.getByRole("link", { name: "Customers" }).click(); await go(agency, "New customer");
  await agency.getByLabel("Business name").fill("Harbour Dental"); await agency.getByLabel("Contact email").fill("desk@harbour.test"); await agency.getByLabel("Invite their admin").fill("boss@harbour.test"); await agency.locator("select").first().selectOption({ index: 1 }); await go(agency, "Create customer");
  const invite = await link(agency);
  await agency.getByRole("link", { name: "Harbour Dental" }).click(); await heading(agency, "Harbour Dental");
  const customerUrl = agency.url();
  await go(agency, "Record a payment"); await agency.getByLabel("Bank or UPI reference").fill("UTR900001"); await agency.locator("form").getByRole("button", { name: "Record payment" }).click();
  await agency.getByText("UTR900001").waitFor(); await agency.getByText("Renews on").waitFor(); await shot(agency, "agency-customer");
  await agency.getByRole("link", { name: "Dashboard" }).click(); await heading(agency, "Dashboard"); assert.match(await agency.locator("dl").first().innerText(), /₹15,000/); await shot(agency, "agency-dashboard");

  const boss = await join(invite, "Harbour Boss"); await heading(boss, "Harbour Dental");
  await boss.waitForFunction(() => document.title === "Coastal Assist");
  assert(!(await boss.content()).includes("NexAgent"), "platform name leaks into a customer page"); await shot(boss, "customer-portal");
  for (const [p, url] of [[boss, customerUrl], [boss, "/admin"], [boss, "/agency/coastal-automations"], [rival, "/agency/coastal-automations"], [rival, customerUrl.replace("coastal-automations", "rival-bots")], [rival, "/portal/harbour-dental"], [agency, "/admin/agencies"]]) {
    await p.goto(new URL(url, BASE).href); await heading(p, "Page not found");
  }
  await agency.goto(customerUrl); await go(agency, "Suspend"); await agency.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click(); await agency.getByRole("button", { name: "Activate" }).waitFor();
  await boss.goto(BASE); await heading(boss, "No active account");

  for (const [p, path, n] of [[admin, "/admin", "m-admin"], [agency, customerUrl, "m-customer"], [agency, "/agency/coastal-automations/plans", "m-plans"], [admin, "/admin/audit", "m-audit"], [admin, "/admin/team", "m-team"]]) { await p.setViewportSize({ width: 390, height: 800 }); await p.goto(new URL(path, BASE).href); await shot(p, n); }
  await admin.setViewportSize({ width: 1280, height: 850 }); await admin.goto(BASE + "/admin"); await shot(admin, "admin-dashboard"); await admin.goto(BASE + "/admin/audit"); await shot(admin, "admin-audit");
  await go(admin, "Sign out"); await heading(admin, "Sign in");
  await agency.goto(BASE + "/a/harbour-dental");
  const anon = await open(); await anon.goto(BASE + "/portal/harbour-dental"); await heading(anon, "Sign in"); await anon.getByText("Coastal Assist").waitFor(); await shot(anon, "branded-login");
  assert.deepEqual(problems, []);
  console.log("e2e passed");
} finally { await browser?.close(); server.kill(); }

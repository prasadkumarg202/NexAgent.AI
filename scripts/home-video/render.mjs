// Draws the home page video from index.html. Needs ffmpeg.
//   node scripts/home-video/render.mjs            both shapes and their still pictures, into apps/web/public/home
//   node scripts/home-video/render.mjs 8.5 24     stills at those seconds, into /tmp/home-video, to check a change
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
const FPS = 30, STILL = 24.4, times = process.argv.slice(2).map(Number), to = times.length ? process.env.OUT ?? "/tmp/home-video" : "apps/web/public/home";
mkdirSync(to, { recursive: true });
const ffmpeg = (...args) => spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", ...args], { stdio: ["pipe", "inherit", "inherit"] });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
await Promise.all([["linkedin-posts", 1920, 1080], ["linkedin-posts-tall", 1080, 1350]].map(async ([name, width, height]) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("pageerror", (e) => { throw e; });
  await page.goto(new URL(`index.html${name.endsWith("tall") ? "?tall" : ""}`, import.meta.url).href);
  await page.evaluate(() => Promise.all(["400", "500", "600", "700"].map((w) => document.fonts.load(`${w} 30px IS`))));
  const frame = async (t) => { await page.evaluate((s) => window.render(s), t); return page.screenshot({ type: "jpeg", quality: 96 }); };
  if (times.length) { for (const t of times) { await page.evaluate((s) => window.render(s), t); await page.screenshot({ path: `${to}/${name}-${t}.png` }); } return; }
  const video = ffmpeg("-framerate", FPS, "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", `${to}/${name}.mp4`);
  for (let i = 0, n = Math.round(await page.evaluate(() => window.DURATION) * FPS); i < n; i++) if (!video.stdin.write(await frame(i / FPS))) await once(video.stdin, "drain");
  video.stdin.end(); if ((await once(video, "close"))[0]) throw new Error("ffmpeg failed");
  const still = ffmpeg("-i", "-", "-c:v", "libwebp", "-quality", "86", `${to}/${name}.webp`); still.stdin.end(await frame(STILL)); await once(still, "close");
}));
await browser.close();

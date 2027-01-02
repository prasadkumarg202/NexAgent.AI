"use client";
import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui";
const LABEL = "Silent animation. You add a topic and a date. A research agent quotes your blog, a writing agent drafts the post, an editor agent scores it and rewrites a weak line, and a picture agent designs an image. You press Approve. A publishing agent then posts it to LinkedIn at the planned time.";
/** Plays only while it is on screen, and never by itself for people who ask for less motion. The files come from scripts/home-video. */
function Clip({ name, width, height, className }: { name: string; width: number; height: number; className: string }) {
  const ref = useRef<HTMLVideoElement>(null), [on, setOn] = useState(false), Icon = on ? Pause : Play;
  useEffect(() => {
    const v = ref.current!;
    let seen = false, wanted = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    v.muted = true;
    // Pausing it by hand is remembered. Pausing because it scrolled away is not.
    const paused = () => { setOn(false); if (seen) wanted = false; }, played = () => { setOn(true); wanted = true; };
    const watch = new IntersectionObserver(([e]) => { seen = e!.isIntersecting; if (!seen) v.pause(); else if (wanted) v.play().catch(() => {}); }, { threshold: 0.35 });
    v.addEventListener("pause", paused); v.addEventListener("play", played); watch.observe(v);
    return () => { watch.disconnect(); v.removeEventListener("pause", paused); v.removeEventListener("play", played); };
  }, []);
  // The browser's own controls would cover the Approve button in the picture.
  return <div className={className}><video ref={ref} src={`/home/${name}.mp4`} poster={`/home/${name}.webp`} width={width} height={height} aria-label={LABEL} preload="none" muted loop playsInline className="h-auto w-full rounded-xl border border-line" />
    <div className="mt-2 flex justify-end"><Button variant="quiet" onClick={() => { const v = ref.current!; if (v.paused) v.play().catch(() => {}); else v.pause(); }}><Icon aria-hidden className="size-4" />{on ? "Pause video" : "Play video"}</Button></div></div>;
}
export const PostsVideo = () => <><Clip name="linkedin-posts" width={1920} height={1080} className="hidden sm:block" /><Clip name="linkedin-posts-tall" width={1080} height={1350} className="sm:hidden" /></>;

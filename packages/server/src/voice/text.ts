// Turns model output into sentences that can be spoken as they arrive.

/** Removes what makes sense on a screen and not in the ear. */
export const speakable = (s: string) => s
  .replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, " ")
  .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6}|>)\s+/gm, "").replace(/[*_`#|~]+/g, "").replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim();

const SHORT = /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|no|rs|vs|etc|e\.g|i\.e|a\.m|p\.m|[a-z])\.$/i;
export class Sentences {
  private buf = "";
  constructor(private max: number) {}
  push(t: string): string[] { this.buf += t; return this.take(false); }
  end(): string[] { return this.take(true); }
  private take(all: boolean): string[] {
    const out: string[] = [];
    const re = /[.!?।؟]+["')\]]*(?=\s)|\n+/g;
    for (let m; (m = re.exec(this.buf));) {
      const s = this.buf.slice(0, m.index + m[0].length);
      if (m[0][0] === "." && SHORT.test(s)) continue;
      out.push(s); this.buf = this.buf.slice(s.length); re.lastIndex = 0;
    }
    if (all) { out.push(this.buf); this.buf = ""; }
    return out.map(speakable).filter((s) => /[\p{L}\p{N}]/u.test(s)).flatMap((s) => this.fit(s));
  }
  /** Breaks a sentence that is too long for the provider at a comma or a space. */
  private fit(s: string): string[] {
    const out: string[] = [];
    while (s.length > this.max) {
      const w = s.slice(0, this.max), i = Math.max(w.lastIndexOf(", ") + 1, w.lastIndexOf("; ") + 1), cut = i > this.max / 3 ? i : w.lastIndexOf(" ") > 0 ? w.lastIndexOf(" ") : this.max;
      out.push(s.slice(0, cut).trim()); s = s.slice(cut).trim();
    }
    return s ? [...out, s] : out;
  }
}

/** Short lines the call itself needs. Other languages stay silent rather than switch to English. */
export const LINES: Record<string, { stillThere: string; goodbye: string; trouble: string; transfer: string; handoff: string }> = {
  en: { stillThere: "Are you still there?", goodbye: "I can't hear you, so I'll end the call now. Goodbye.", trouble: "Sorry, I'm having trouble right now. Please try again later.", transfer: "I'll put you through to someone now.", handoff: "I'll ask someone from our team to get back to you." },
  hi: { stillThere: "क्या आप लाइन पर हैं?", goodbye: "मुझे आपकी आवाज़ नहीं आ रही है, इसलिए मैं कॉल समाप्त कर रही हूँ। नमस्ते।", trouble: "माफ़ कीजिए, अभी कुछ समस्या आ रही है। कृपया थोड़ी देर बाद फिर कॉल करें।", transfer: "मैं अभी आपकी बात हमारी टीम से करवाती हूँ।", handoff: "हमारी टीम से कोई आपसे जल्द संपर्क करेगा।" },
};

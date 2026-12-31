// Words a visitor sees. The agent's own language is set in the agent, not here.
const en = {
  hint: "Write a message", send: "Send", attach: "Send a file", close: "Close chat", person: "Talk to a person", older: "Show earlier messages", assistant: "Assistant", you: "You", team: "Team member", typing: "Writing a reply",
  waiting: "A person has been asked to join. You can keep writing here.", joined: "{name} joined the chat", left: "The assistant is answering again", closed: "This chat was closed. Write again to start a new one.", failed: "The assistant couldn't answer that.",
  notSent: "Not sent.", retry: "Try again", offline: "Can't connect. Trying again.", unavailable: "This chat isn't available right now.", start: "Start chat", name: "Name", email: "Email", phone: "Phone", optional: "optional", needed: "Fill this in to start.", badEmail: "Enter a valid email address.", privacy: "Privacy policy", tooBig: "Send a file under 5 MB.", sources: "Sources",
};
type Words = typeof en;
const hi: Words = {
  hint: "संदेश लिखें", send: "भेजें", attach: "फ़ाइल भेजें", close: "चैट बंद करें", person: "किसी व्यक्ति से बात करें", older: "पुराने संदेश दिखाएँ", assistant: "सहायक", you: "आप", team: "टीम सदस्य", typing: "जवाब लिखा जा रहा है",
  waiting: "एक व्यक्ति को बुलाया गया है। आप यहाँ लिखते रह सकते हैं।", joined: "{name} चैट में शामिल हुए", left: "अब सहायक फिर से जवाब दे रहा है", closed: "यह चैट बंद हो गई है। नई चैट के लिए फिर से लिखें।", failed: "सहायक इसका जवाब नहीं दे सका।",
  notSent: "नहीं भेजा गया।", retry: "फिर कोशिश करें", offline: "कनेक्ट नहीं हो रहा। फिर कोशिश हो रही है।", unavailable: "यह चैट अभी उपलब्ध नहीं है।", start: "चैट शुरू करें", name: "नाम", email: "ईमेल", phone: "फ़ोन", optional: "वैकल्पिक", needed: "शुरू करने के लिए इसे भरें।", badEmail: "सही ईमेल पता लिखें।", privacy: "गोपनीयता नीति", tooBig: "5 MB से छोटी फ़ाइल भेजें।", sources: "स्रोत",
};
const te: Words = {
  hint: "సందేశం రాయండి", send: "పంపండి", attach: "ఫైల్ పంపండి", close: "చాట్ మూసివేయండి", person: "ఒక వ్యక్తితో మాట్లాడండి", older: "పాత సందేశాలు చూపించు", assistant: "సహాయకుడు", you: "మీరు", team: "బృంద సభ్యుడు", typing: "సమాధానం రాస్తోంది",
  waiting: "ఒక వ్యక్తిని పిలిచాము. మీరు ఇక్కడ రాస్తూ ఉండవచ్చు.", joined: "{name} చాట్‌లో చేరారు", left: "సహాయకుడు మళ్లీ సమాధానం ఇస్తున్నారు", closed: "ఈ చాట్ ముగిసింది. కొత్తది ప్రారంభించడానికి మళ్లీ రాయండి.", failed: "సహాయకుడు దీనికి సమాధానం ఇవ్వలేకపోయారు.",
  notSent: "పంపబడలేదు.", retry: "మళ్లీ ప్రయత్నించండి", offline: "కనెక్ట్ కావడం లేదు. మళ్లీ ప్రయత్నిస్తోంది.", unavailable: "ఈ చాట్ ప్రస్తుతం అందుబాటులో లేదు.", start: "చాట్ ప్రారంభించండి", name: "పేరు", email: "ఈమెయిల్", phone: "ఫోన్", optional: "ఐచ్ఛికం", needed: "ప్రారంభించడానికి దీన్ని నింపండి.", badEmail: "సరైన ఈమెయిల్ చిరునామా రాయండి.", privacy: "గోప్యతా విధానం", tooBig: "5 MB కంటే చిన్న ఫైల్ పంపండి.", sources: "మూలాలు",
};
const ta: Words = {
  hint: "செய்தியை எழுதுங்கள்", send: "அனுப்பு", attach: "கோப்பை அனுப்பு", close: "அரட்டையை மூடு", person: "ஒருவருடன் பேசுங்கள்", older: "பழைய செய்திகளைக் காட்டு", assistant: "உதவியாளர்", you: "நீங்கள்", team: "குழு உறுப்பினர்", typing: "பதில் எழுதப்படுகிறது",
  waiting: "ஒருவரை அழைத்துள்ளோம். நீங்கள் இங்கே தொடர்ந்து எழுதலாம்.", joined: "{name} அரட்டையில் இணைந்தார்", left: "உதவியாளர் மீண்டும் பதிலளிக்கிறார்", closed: "இந்த அரட்டை முடிந்தது. புதியதைத் தொடங்க மீண்டும் எழுதுங்கள்.", failed: "உதவியாளரால் இதற்குப் பதிலளிக்க முடியவில்லை.",
  notSent: "அனுப்பப்படவில்லை.", retry: "மீண்டும் முயற்சி செய்", offline: "இணைக்க முடியவில்லை. மீண்டும் முயல்கிறது.", unavailable: "இந்த அரட்டை இப்போது கிடைக்கவில்லை.", start: "அரட்டையைத் தொடங்கு", name: "பெயர்", email: "மின்னஞ்சல்", phone: "தொலைபேசி", optional: "விருப்பம்", needed: "தொடங்க இதை நிரப்பவும்.", badEmail: "சரியான மின்னஞ்சல் முகவரியை எழுதவும்.", privacy: "தனியுரிமைக் கொள்கை", tooBig: "5 MB-க்கு குறைவான கோப்பை அனுப்பவும்.", sources: "ஆதாரங்கள்",
};
const ALL = { en, hi, te, ta };
export type Lang = keyof typeof ALL;
export const pickLang = (setting: string, browser: string): Lang => { const l = (setting === "auto" ? browser : setting).slice(0, 2).toLowerCase(); return l in ALL ? (l as Lang) : "en"; };
export const words = (l: Lang) => ALL[l];

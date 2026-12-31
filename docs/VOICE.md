# Voice calls

An agent can answer the phone, call people who agreed to it, and talk in a browser. A call uses the same agent, knowledge, inbox and plan limits as the website chat. The transcript is an ordinary conversation.

```mermaid
flowchart LR
  T[Twilio] -->|signed webhook, audio| P[Traefik or Caddy]
  E[Exotel] -->|password, audio| P
  B[Browser test call] -->|one-time ticket, audio| P
  P -->|/voice/| V[voice service]
  V --> S1[Listening: Whisper here, Groq, OpenAI or Sarvam]
  V --> A[The agent and its AI model]
  V --> S2[Speaking: Kokoro here, Groq, OpenAI or Sarvam]
  V --> DB[(PostgreSQL)]
```

## What is free and what isn't

Checked in December 2026. Limits and prices change, so check them again before you rely on them.

| Part | Free | Paid |
| --- | --- | --- |
| Listening | Whisper on this server, with no quota. Or Groq: [100 requests and 2 hours of audio a day](https://console.groq.com/docs/rate-limits), about 10 short calls | [Sarvam, ₹0.49 a minute](https://docs.sarvam.ai/api/getting-started/pricing.md), for Indian languages |
| Speaking | Kokoro on this server, for English and Hindi, with no quota. Groq speaks [English and Arabic only](https://console.groq.com/docs/text-to-speech/orpheus), 100 requests a day | [Sarvam, ₹2 to ₹3 per 1,000 letters](https://docs.sarvam.ai/api/getting-started/pricing.md) |
| The AI model | See [Architecture](ARCHITECTURE.md#free-llms-what-they-can-and-cant-do). One call uses several requests | |
| Phone number and minutes | **Never free** | Twilio, Exotel or another phone company |

Telugu, Tamil and the other Indian languages need Sarvam or another provider. We found no free voice for them that may be used commercially and that we could test.

## How fast it is

Measured on 4 processor cores with the AI model replaced by an instant stand-in. A real model adds its own time.

| | English | Hindi |
| --- | --- | --- |
| Hearing a sentence | 0.7 to 0.9 s, correct in our tests | 1.9 to 2.8 s, with some misspelt words |
| Speaking a sentence | 0.5 to 1.6 s | 0.8 to 2.2 s |

The agent also waits for a pause, 0.7 s by default, before it replies. With 2 cores expect about twice these times. Our own speech service handles one job at a time, so it suits one or two calls at once. For more calls, or for Hindi, use a provider.

## Turn it on

1. In `.env`, set `COMPOSE_PROFILES=voice` to use providers only. To also run the free speech service, set `COMPOSE_PROFILES=speech` and `SPEECH_URL=http://speech:8000/v1`. That needs about 3 GB of free memory and downloads about 1 GB when it is first built.
2. Run `docker compose up -d --build`. `https://your-domain/voice/health` should answer.
3. A plan that says nothing about voice includes no voice. Set **Voice minutes a month** on your plan and on the agency's plan.
4. Publish an agent. Under **Voice calls**, open it, turn voice on and make a test call. The browser needs https and a microphone.

### A Twilio number

1. **Voice calls → Add connection**: Twilio, with the Account SID and Auth Token.
2. **Add number**, then copy the address into the number's settings in Twilio, under **A call comes in**, as a webhook with HTTP POST.

### An Exotel number

Add the number and copy the `wss://` address, which is shown once. In Exotel's App Bazaar, use it as the address of a [Voicebot applet](https://developer.exotel.com/docs/agentstream/stream-voicebot-applet). Exotel must enable streaming on your account first. Calls come in only. Calling out and passing the caller to a person work with Twilio for now.

## Calling people

- The database refuses an outbound call without live recorded consent for that exact number, or outside the agent's calling hours.
- Say in the greeting who is calling and that it is automated.
- In India, TRAI requires businesses to [declare automated and artificial-voice calls, and the numbers used, to their telecom provider in advance](https://www.trai.gov.in/sites/default/files/2026-09/PR_No119of2026.pdf). Undeclared calls count as spam. Ask your phone company and a lawyer before the first campaign.

## Security

- Twilio's signature is checked on every webhook. Exotel's stream needs a random password, and we keep only its hash.
- A stream can join a call only with a ticket that works once and lasts two minutes.
- The voice service connects to the database as the restricted agent role, for one customer at a time.
- The speech service has no sign-in, so it isn't reachable from outside the containers. It stores no audio.

## Not built yet

Call recording, AI summaries and mood of a call, bookings and CRM updates during a call, calling out or passing on through Exotel, MyOperator and other SIP providers, voicemail detection, and the provider's cost of speech in usage reports.

Not yet tried: a real phone line, and real Groq, OpenAI, Sarvam, Twilio or Exotel accounts. The tests use stand-ins built from their documentation. Make one real test call for each before you sell it.

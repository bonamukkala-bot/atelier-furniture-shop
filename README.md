<div align="center">

# Atelier Fine Furniture

**A full-stack furniture e-commerce platform with an AI voice agent, AI chatbot, admin CRM and delivery management — built for real furniture shops in Hyderabad.**

### [Live demo → atelier-furniture-shop.vercel.app](https://atelier-furniture-shop.vercel.app/)

![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS_v4-06B6D4?logo=tailwindcss&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white)
![Deno](https://img.shields.io/badge/Edge_Functions-Deno-000000?logo=deno&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?logo=vercel&logoColor=white)

[Live demo](https://atelier-furniture-shop.vercel.app/) · [Features](#features) · [Voice agent](#ai-voice-agent) · [Architecture](#architecture) · [Setup](#getting-started)

</div>

---

## Table of contents

- [Overview](#overview)
- [Live demo](#live-demo)
- [Screenshots](#screenshots)
- [Features](#features)
- [AI voice agent](#ai-voice-agent)
- [AI chatbot](#ai-chatbot)
- [Architecture](#architecture)
- [Edge Functions](#edge-functions)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Environment variables and secrets](#environment-variables-and-secrets)
- [Deployment](#deployment)
- [Security](#security)
- [Roadmap](#roadmap)
- [Author](#author)

---

## Overview

Atelier is a production-style, end-to-end e-commerce platform for a premium furniture shop.

- **Customers** browse the catalogue in English, Telugu or Hindi, sign in with email or Google, place orders, track deliveries and chat with an AI assistant.
- **Callers** phone the shop and an **AI voice agent** answers in Telugu, answers questions, takes the order and **connects them live to the owner**.
- **The owner** runs everything from one admin panel: products, stock, orders, deliveries, partners, customers, workers, reviews and every AI phone call with its transcript.
- **Delivery partners** get their own portal with only their assigned deliveries.

**Why it exists:** most local furniture shops in Hyderabad sell through WhatsApp and phone calls. Atelier keeps that familiar flow and adds what they're missing: an online store, order tracking, delivery management and a phone line that never misses a customer.

---

## Live demo

| | Link |
|---|---|
| Storefront | https://atelier-furniture-shop.vercel.app/ |
| Admin panel | https://atelier-furniture-shop.vercel.app/admin (admin login required) |
| Partner portal | https://atelier-furniture-shop.vercel.app/partner/dashboard (partner login required) |

---

## Screenshots

<!-- CHECK: add these images to docs/screenshots/ or remove this section -->

| Storefront | Product page |
|---|---|
| ![Storefront](docs/screenshots/storefront.png) | ![Product](docs/screenshots/product.png) |

| Admin overview | AI agent — call detail |
|---|---|
| ![Admin overview](docs/screenshots/admin-overview.png) | ![Call detail](docs/screenshots/call-detail.png) |

---

## Features

### Customer storefront
- Product catalogue with categories, multi-image galleries and live stock status
- English, Telugu and Hindi interface (react-i18next)
- Customer accounts with email and Google sign-in (Supabase Auth)
- Saved delivery addresses with OpenStreetMap address search and "use my current location"
- Online ordering by signed-in customers; guest enquiries through WhatsApp and call buttons
- Delivery check by address and zone, with an estimated delivery date per zone
- Order tracking page with a step tracker: requested → confirmed → out for delivery → delivered
- Delivery confirmation code shown to the customer and verified by the delivery partner
- AI shopping chatbot
- Skeleton loaders, scroll-reveal animations (Framer Motion), mobile-first responsive layout
- WhatsApp link previews with a custom Open Graph image

### Admin panel
- **Dashboard:** total products, in stock, total orders, pending reviews, total revenue, this week's sales, best-selling product
- **Products:** full CRUD with multi-image upload
- **Orders:** online and offline orders, Requested and Cancelled tabs, Confirm and Reject actions; stock is deducted only when an order is confirmed
- **Deliveries:** delivery zones and fees, partner assignment, confirmation-code verification with manual override
- **Customers:** customer records linked to orders and accounts
- **AI Agent:** call analytics, call list and full call detail pages
- **Workers** and **Settings** (workshop location, delivery zones)
- **Automations:** stale-enquiry follow-up nudges and review-request reminders

### Delivery partner portal
- Separate dashboard showing only that partner's deliveries
- Completes deliveries with the customer's confirmation code

---

## AI voice agent

Customers call the shop's number and talk to an AI assistant built on **OmniDimension**, connected to the Supabase backend through Edge Functions.

### What it does on a call

| Capability | How it works |
|---|---|
| Speaks the caller's language | Telugu mixed with simple English by default; switches to Hindi or English |
| Product questions | Live names, prices and stock from the database (`voice-product-info`) |
| FAQs | Delivery, payment, warranty and care, from the agent's knowledge base |
| Takes orders | Product, quantity, name and **any** delivery address — no pincode needed (`voice-sales` → `book_order`) |
| **Live transfer to the owner** | After the order is saved, the call is handed to the owner's phone during shop hours (OmniDimension Custom API transfer) |
| Order status | Looks up **website orders and phone bookings** by the caller's number, with order-number and name verification for other numbers (`voice-order-status`) |
| Callback tickets | Complaints, custom requests and anything it can't answer |

### How calls reach the dashboard

1. A call ends and OmniDimension sends a post-call webhook to `voice-call-webhook`.
2. The raw payload is stored in `voice_webhook_raw`.
3. A Postgres trigger maps it into `voice_conversations`: caller, duration, summary, transcript and outcome.
4. The admin **AI Agent** section shows:
   - **Overview:** calls handled, talk time, outcomes, needs-attention count
   - **Calls:** filterable list by outcome, review status and caller
   - **Call detail:** extracted details, sentiment, the booking from the call, review and quality actions, the recording (`voice-recording`) and a chat-style transcript

### Reliability
- `book_order` answers within a couple of seconds; address geocoding runs in the background.
- If anything fails, the call falls back to a callback ticket or a direct transfer, so the caller never hears an error.
- Inbound and outbound calls are told apart, so the correct customer number is always used.
- Transfers only happen during shop hours (checked in India time); outside hours the owner calls back.

---

## AI chatbot

A shopping assistant on the storefront (`chat-bot`) powered by a **Groq** LLM, with a configurable primary and fallback model. `chat-bot-health` checks that the chatbot and its model are reachable.

---

## Architecture

```mermaid
flowchart LR
  subgraph Users
    C[Customer]
    A[Admin]
    P[Delivery partner]
    PH[Caller's phone]
  end

  subgraph Vercel
    FE[React + Vite SPA]
  end

  subgraph Supabase
    AUTH[Auth<br/>Email + Google]
    DB[(Postgres<br/>RLS, RPCs, triggers)]
    ST[Storage<br/>product images]
    subgraph Edge Functions
      CB[chat-bot<br/>chat-bot-health]
      VS[voice-sales]
      VP[voice-product-info]
      VO[voice-order-status]
      VW[voice-call-webhook]
      VR[voice-recording]
    end
  end

  OD[OmniDimension<br/>voice agent]
  GQ[Groq LLM]
  OSM[OpenStreetMap<br/>Nominatim]
  OWNER[Owner's phone]

  C --> FE
  A --> FE
  P --> FE
  FE --> AUTH
  FE --> DB
  FE --> ST
  FE --> CB
  FE --> VR
  CB --> GQ
  PH --> OD
  OD -- tool calls --> VS
  OD -- tool calls --> VP
  OD -- tool calls --> VO
  OD -- post-call webhook --> VW
  VS --> OSM
  VS --> DB
  VP --> DB
  VO --> DB
  VW --> DB
  VR --> OD
  OD -- live transfer --> OWNER
```

---

## Edge Functions

All functions run on Supabase Edge Functions (Deno) at `https://<project-ref>.supabase.co/functions/v1/<name>`.

| Function | Called by | Purpose |
|---|---|---|
| `chat-bot` | Storefront | AI shopping chatbot (Groq LLM with fallback model) |
| `chat-bot-health` | Admin / monitoring | Health check for the chatbot and model |
| `voice-product-info` | Voice agent tool | Product names, prices and stock for callers |
| `voice-sales` | Voice agent tools | `book_order` (save order + owner transfer), callback tickets and legacy delivery actions |
| `voice-order-status` | Voice agent tool | Order status for website orders and phone bookings |
| `voice-call-webhook` | OmniDimension post-call webhook | Stores every finished call for the dashboard |
| `voice-recording` | Admin call detail page | Fresh signed recording link, admins only |

Voice tools use the path form for actions, for example `/functions/v1/voice-sales/book_order`.

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite, Tailwind CSS v4, Framer Motion |
| Internationalisation | react-i18next (English, Telugu, Hindi) |
| Database | Supabase Postgres with Row Level Security, RPC functions and triggers |
| Auth | Supabase Auth (email and Google) with admin and partner roles |
| Serverless | Supabase Edge Functions (Deno), 7 functions |
| AI chatbot | Groq LLM with a fallback model |
| Voice agent | OmniDimension: custom API tools, post-call webhook, live call transfer |
| Maps and geocoding | OpenStreetMap Nominatim + haversine zone matching |
| Hosting | Vercel (frontend), Supabase Mumbai region (backend) |
| Monitoring | Uptime Robot |

---

## Project structure

```
atelier-clean/
├── docs/                          # Documentation and screenshots
├── public/                        # Static assets, icons, Open Graph image
├── scripts/
│   ├── generate-icons.ps1         # Generates app icons
│   └── test-reviews.js            # Review-request test script
├── src/
│   ├── components/
│   │   ├── aiagent/               # AI Agent: OverviewTab, CallsTab, CallDetail
│   │   ├── AiAgent.tsx
│   │   ├── DeliveryChecker.tsx
│   │   └── OrderForm.tsx
│   ├── integrations/supabase/     # Supabase client and generated types
│   └── lib/                       # nominatim.ts, aiAgentUtils.ts and helpers
├── supabase/
│   ├── functions/
│   │   ├── _shared/               # Shared helpers (geocoding, zone matching)
│   │   ├── chat-bot/
│   │   ├── chat-bot-health/
│   │   ├── voice-call-webhook/
│   │   ├── voice-order-status/
│   │   ├── voice-product-info/
│   │   ├── voice-recording/
│   │   └── voice-sales/
│   ├── migrations/                # Database migrations
│   ├── snapshots/                 # Reference SQL (not applied automatically)
│   └── config.toml                # Function settings (JWT verification etc.)
├── index.html
├── vite.config.ts
├── vercel.json                    # SPA routing on Vercel
├── eslint.config.js
├── tsconfig.json / tsconfig.app.json / tsconfig.node.json
└── package.json
```

---

## Getting started

### Prerequisites
- Node.js 18 or later
- A Supabase project
- Supabase CLI (used through `npx`)

### Install and run

```bash
git clone https://github.com/bonamukkala-bot/atelier-furniture-shop.git
cd atelier-furniture-shop
npm install
# create .env with the frontend variables below
npm run dev
```

The app runs at `http://localhost:5173`.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the dev server |
| `npm run build` | Type-check and build for production |
| `npm run preview` | Preview the production build |
| `npm run lint` | Run ESLint |

---

## Environment variables and secrets

### Frontend (`.env` locally, Environment Variables in Vercel)

<!-- CHECK: confirm these names match your .env -->

| Variable | Purpose |
|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase public anon key |
| `VITE_CUSTOMER_SIGNIN` | `true` to show customer sign-in |

### Edge Function secrets (Supabase → Edge Functions → Secrets)

| Secret | Used by | Purpose |
|---|---|---|
| `GROQ_API_KEY` | `chat-bot`, `chat-bot-health` | Groq API key |
| `GROQ_MODEL` | `chat-bot` | Primary chatbot model |
| `GROQ_FALLBACK_MODEL` | `chat-bot` | Fallback model if the primary fails |
| `VOICE_AGENT_SECRET` | `voice-sales`, `voice-product-info`, `voice-order-status` | Shared secret every voice tool call must send |
| `VOICE_WEBHOOK_KEY` | `voice-call-webhook` | Key the post-call webhook must send |
| `OMNIDIM_API_KEY` | `voice-recording` | OmniDimension API key for call recordings |
| `OWNER_TRANSFER_NUMBER` | `voice-sales` | Owner's number for live call transfer, in `+91XXXXXXXXXX` format |
| `AGENT_PHONE_LAST10` | `voice-sales`, `voice-order-status` | Last 10 digits of the agent's number, to tell inbound and outbound calls apart |
| `TRANSFER_IGNORE_HOURS` | `voice-sales` | Testing only: `true` skips the shop-hours check. Delete in production |

Supabase also provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to every function automatically.

Never commit `.env`, `.env.local` or any secret value.

---

## Deployment

### Frontend
Pushing to `main` deploys automatically on Vercel.

### Edge Functions

```bash
npx supabase functions deploy chat-bot --project-ref <project-ref>
npx supabase functions deploy chat-bot-health --project-ref <project-ref>
npx supabase functions deploy voice-product-info --project-ref <project-ref>
npx supabase functions deploy voice-sales --project-ref <project-ref>
npx supabase functions deploy voice-order-status --project-ref <project-ref>
npx supabase functions deploy voice-call-webhook --project-ref <project-ref>
npx supabase functions deploy voice-recording --project-ref <project-ref>
```

### Voice agent (OmniDimension)
1. Create custom API tools pointing to the Edge Functions, using the path form for actions (for example `/functions/v1/voice-sales/book_order`), with **Pass call metadata** on and the `VOICE_AGENT_SECRET` header.
2. Turn on **Custom API transfer** and a static **Call transfer** to the owner as a backup.
3. Set the post-call webhook to `voice-call-webhook` with the `VOICE_WEBHOOK_KEY` header.
4. Set speech-to-text to Telugu, then Save and Deploy the agent.

---

## Security

- Row Level Security on every table; customers only see their own orders and addresses
- Admin and partner access checked in the database (`is_admin`) and in Edge Functions
- Voice tools require a shared secret; the webhook requires its own key
- Voice database functions are executable only by `service_role`
- API keys live only in Edge Function secrets; nothing secret reaches the browser
- Call recordings are fetched as fresh signed links for admins only and never stored
- The voice agent never reads out addresses, amounts or delivery confirmation codes
- Logs record reason codes only, never phone numbers, names or addresses

---

## Roadmap

- [ ] After-hours WhatsApp or email alert to the owner for new phone orders
- [ ] New requests list for all voice bookings in the admin panel
- [ ] Call recording player for every call
- [ ] Online payments

---

## Author

**Bonamukkala Charan Reddy**
B.Sc Computer Science (Generative AI), NIAT Hyderabad

- Portfolio: [bonamukkala-charan.vercel.app](https://bonamukkala-charan.vercel.app)
- Instagram: [@charan.insights](https://instagram.com/charan.insights)

<!-- CHECK: add a LICENSE file or change this section -->
## License

This project is a portfolio piece. All rights reserved.

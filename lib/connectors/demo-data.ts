import type { ConnectorPost } from "./types";

export type DemoPostSeed = Omit<ConnectorPost, "retrievedAt">;

/**
 * Sample Threads-style posts used only by the local demo connector.
 * They are synthetic, contain no real people, and have no permalinks.
 */
export const DEMO_POSTS: DemoPostSeed[] = [
  {
    externalPostId: "demo-001",
    authorIdentifier: "rina.kurniawan",
    content:
      "We just finished a brand refresh but our website still looks like it was built in 2014. Anyone here specialize in website redesign for small consultancies? Looking to start early January.",
    permalink: null,
    publishedAt: "2026-12-22T09:15:00.000Z",
  },
  {
    externalPostId: "demo-002",
    authorIdentifier: "putri.anggraini",
    content:
      "Does anyone know a good web developer for a quick landing page? My team is launching a new product next month and we need it live before the campaign.",
    permalink: null,
    publishedAt: "2026-12-22T11:30:00.000Z",
  },
  {
    externalPostId: "demo-003",
    authorIdentifier: "budisantoso.dev",
    content:
      "Looking for a web developer to build a company profile website for our interior design studio. 6-8 pages, copy is ready, budget around 15-25 million IDR. DM me if you're available this month.",
    permalink: null,
    publishedAt: "2026-12-21T14:40:00.000Z",
  },
  {
    externalPostId: "demo-004",
    authorIdentifier: "kopi.kita.id",
    content:
      "Our coffee brand is growing and we want to start selling online. Need an e-commerce website connected to payment gateway and local courier shipping. Any recommendations?",
    permalink: null,
    publishedAt: "2026-12-21T08:05:00.000Z",
  },
  {
    externalPostId: "demo-005",
    authorIdentifier: "jessica.lim",
    content:
      "Does anyone know a reliable web developer? My friend's dental clinic needs a booking website with appointment reminders. Please only recommend people you've actually worked with.",
    permalink: null,
    publishedAt: "2026-12-20T17:20:00.000Z",
  },
  {
    externalPostId: "demo-006",
    authorIdentifier: "arif.wibowo",
    content:
      "Hot take: most small businesses don't need a fancy website, they need a clear offer and a Google Maps pin. Change my mind.",
    permalink: null,
    publishedAt: "2026-12-20T11:10:00.000Z",
  },
  {
    externalPostId: "demo-007",
    authorIdentifier: "melati.studio",
    content:
      "We're launching a SaaS for HR teams and need a web application built: dashboard, billing, and team roles. We have Figma designs and a detailed spec. Looking for a development partner for 3 months.",
    permalink: null,
    publishedAt: "2026-12-19T16:30:00.000Z",
  },
  {
    externalPostId: "demo-008",
    authorIdentifier: "dimas.prasetyo",
    content:
      "Finally shipped our new landing page after three weekends. Learned a lot about Next.js and Tailwind. Next up: adding a blog.",
    permalink: null,
    publishedAt: "2026-12-19T10:00:00.000Z",
  },
  {
    externalPostId: "demo-009",
    authorIdentifier: "sinta.dewi",
    content:
      "Anyone else at the #JakartaCoffeeFest? The pour-over line is worth it.",
    permalink: null,
    publishedAt: "2026-12-19T05:30:00.000Z",
  },
  {
    externalPostId: "demo-010",
    authorIdentifier: "sarah.wijaya",
    content:
      "Recommendations for a good web development agency in Jakarta? We need a new website for our logistics company, ideally with a tracking page and multilingual support.",
    permalink: null,
    publishedAt: "2026-12-18T13:45:00.000Z",
  },
  {
    externalPostId: "demo-011",
    authorIdentifier: "toko.bunga.rahma",
    content:
      "Our online store on Instagram is getting too many DMs. We want to move to a proper e-commerce website with product variants, vouchers, and WhatsApp checkout. Who can help?",
    permalink: null,
    publishedAt: "2026-12-18T07:25:00.000Z",
  },
  {
    externalPostId: "demo-012",
    authorIdentifier: "andrew.tan",
    content:
      "What's the best way to price a website project for a restaurant? Fixed price or hourly? I always underestimate revisions.",
    permalink: null,
    publishedAt: "2026-12-17T15:00:00.000Z",
  },
  {
    externalPostId: "demo-013",
    authorIdentifier: "clara.halim",
    content:
      "Looking to revamp our outdated company website. It's slow on mobile and hard to update. Is there anyone who does redesign + CMS migration for B2B companies?",
    permalink: null,
    publishedAt: "2026-12-17T09:30:00.000Z",
  },
  {
    externalPostId: "demo-014",
    authorIdentifier: "yoga.p",
    content:
      "Need a web app for our field sales team: visit reports, simple CRM, and offline mode. We're currently using spreadsheets and losing track of follow-ups.",
    permalink: null,
    publishedAt: "2026-12-16T12:00:00.000Z",
  },
  {
    externalPostId: "demo-015",
    authorIdentifier: "nadia.putri",
    content:
      "Just tried the new coffee shop on Jl. Kemang. The cold brew is unreal. Go before the weekend crowd finds it.",
    permalink: null,
    publishedAt: "2026-12-16T06:15:00.000Z",
  },
  {
    externalPostId: "demo-016",
    authorIdentifier: "budi.arsitek",
    content:
      "We need a website for our architecture firm: portfolio-focused, 10-12 project pages, and fast on mobile. Can anyone recommend a freelancer or small studio?",
    permalink: null,
    publishedAt: "2026-12-15T14:10:00.000Z",
  },
  {
    externalPostId: "demo-017",
    authorIdentifier: "kevin.santoso",
    content:
      "Hiring a freelance web developer for a 6-week landing page project. Must know React and Tailwind, can start ASAP. Drop your portfolio below.",
    permalink: null,
    publishedAt: "2026-12-15T08:40:00.000Z",
  },
  {
    externalPostId: "demo-018",
    authorIdentifier: "dewi.lestari",
    content:
      "Thinking about opening an online store for my handmade jewelry. Is Shopify worth it for a beginner, or should I just use Instagram DMs for now?",
    permalink: null,
    publishedAt: "2026-12-14T11:05:00.000Z",
  },
  {
    externalPostId: "demo-019",
    authorIdentifier: "fajar.m",
    content:
      "Our booking system is falling apart. We run a small physiotherapy clinic and need a custom web app to manage schedules, therapists, and patient reminders. Budget is approved for the right team.",
    permalink: null,
    publishedAt: "2026-12-14T07:50:00.000Z",
  },
  {
    externalPostId: "demo-020",
    authorIdentifier: "gita.permata",
    content:
      "Sharing my 2027 goal: read 24 books and finally learn to cook something other than instant noodles. Any book recommendations?",
    permalink: null,
    publishedAt: "2026-12-13T10:20:00.000Z",
  },
  {
    externalPostId: "demo-021",
    authorIdentifier: "hendra.wijaya",
    content:
      "We're a growing fashion brand and our website can't handle launches. It crashes every drop. Anyone know how to fix performance and redesign the product catalog before our next collection?",
    permalink: null,
    publishedAt: "2026-12-13T08:00:00.000Z",
  },
  {
    externalPostId: "demo-022",
    authorIdentifier: "intan.sari",
    content:
      "Can someone explain the difference between a landing page and a full website? I'm not sure what my bakery actually needs.",
    permalink: null,
    publishedAt: "2026-12-12T13:15:00.000Z",
  },
  {
    externalPostId: "demo-023",
    authorIdentifier: "reza.mahendra",
    content:
      "Our company wants to build an internal web app for inventory and purchase orders. We have 12 branches and currently everything is on Excel. Looking for a team that has done this before.",
    permalink: null,
    publishedAt: "2026-12-12T07:40:00.000Z",
  },
  {
    externalPostId: "demo-024",
    authorIdentifier: "joko.susilo",
    content:
      "Need help building a company website for our construction firm. 5 pages, company profile plus project gallery. We have a domain but nothing built yet. Looking to start ASAP.",
    permalink: null,
    publishedAt: "2026-12-11T09:00:00.000Z",
  },
  {
    externalPostId: "demo-025",
    authorIdentifier: "laras.ati",
    content:
      "Our old WordPress site is slow and hard to edit. Looking for someone to redesign it and set up a simple CMS for our travel agency. Budget around 20 million IDR.",
    permalink: null,
    publishedAt: "2026-12-10T15:25:00.000Z",
  },
  {
    externalPostId: "demo-026",
    authorIdentifier: "miko.wijaya",
    content:
      "Any recommendations for a web app developer who can build a member portal with login and monthly payments? We already validated the idea and have 200 beta users waiting.",
    permalink: null,
    publishedAt: "2026-12-09T12:35:00.000Z",
  },
  {
    externalPostId: "demo-027",
    authorIdentifier: "nina.kusuma",
    content:
      "Just redesigned my bedroom and it looks like a Pinterest board. Next project: the kitchen.",
    permalink: null,
    publishedAt: "2026-12-08T08:10:00.000Z",
  },
  {
    externalPostId: "demo-028",
    authorIdentifier: "andi.pratama",
    content:
      "We are looking for a web developer to rebuild our e-commerce store on a modern stack. The current site is slow and checkout drops. Timeline: 8 weeks.",
    permalink: null,
    publishedAt: "2026-12-07T09:45:00.000Z",
  },
  {
    externalPostId: "demo-029",
    authorIdentifier: "dr.amelia",
    content:
      "We need a simple website for our new dental clinic in Bandung. 4 pages, an online booking form, and directions. Who should we talk to?",
    permalink: null,
    publishedAt: "2026-12-16T09:20:00.000Z",
  },
  {
    externalPostId: "demo-030",
    authorIdentifier: "warung.nusantara",
    content:
      "Our restaurant needs a website with menu, reservation form, and location map. We don't have any design yet, just photos and text. Target launch: end of January.",
    permalink: null,
    publishedAt: "2026-12-10T08:35:00.000Z",
  },
  {
    externalPostId: "demo-031",
    authorIdentifier: "dapur.melati",
    content:
      "Butuh jasa pembuatan website untuk toko kue rumahan. Mau ada katalog produk, form pesanan, dan pembayaran QRIS. Budget sekitar 5 juta, target selesai bulan depan.",
    permalink: null,
    publishedAt: "2026-12-23T08:30:00.000Z",
  },
  {
    externalPostId: "demo-032",
    authorIdentifier: "rangga.pratama",
    content:
      "Cari web developer untuk bikin landing page peluncuran produk. Deadline 3 minggu, copy dan desain di Figma sudah siap.",
    permalink: null,
    publishedAt: "2026-12-22T13:45:00.000Z",
  },
  {
    externalPostId: "demo-033",
    authorIdentifier: "nurul.hidayah",
    content:
      "Saya sedang mencari web developer untuk membuat aplikasi web internal: absensi dan inventaris untuk 4 cabang. Budget sudah disetujui, bisa mulai bulan ini.",
    permalink: null,
    publishedAt: "2026-12-21T09:10:00.000Z",
  },
  {
    externalPostId: "demo-034",
    authorIdentifier: "klinik.senyum",
    content:
      "Website klinik gigi kami lambat dan susah diupdate. Butuh redesign sekaligus migrasi ke CMS yang gampang dipakai, ada rekomendasi tim?",
    permalink: null,
    publishedAt: "2026-12-20T15:20:00.000Z",
  },
  {
    externalPostId: "demo-035",
    authorIdentifier: "tas.kulit.arka",
    content:
      "Toko online saya di marketplace mulai ramai. Saya mau buka website toko online sendiri dengan katalog produk, ongkir, dan payment gateway lokal. Who can help?",
    permalink: null,
    publishedAt: "2026-12-19T12:00:00.000Z",
  },
  {
    externalPostId: "demo-036",
    authorIdentifier: "rekrutmen.nusantara",
    content:
      "Lowongan web developer untuk tim kami, kirim CV dan portofolio. Bisa remote, mulai Januari.",
    permalink: null,
    publishedAt: "2026-12-18T10:15:00.000Z",
  },
  {
    externalPostId: "demo-037",
    authorIdentifier: "studio.karya.digital",
    content:
      "Kami menyediakan jasa pembuatan website untuk UMKM, open commission. Paket company profile dan toko online tersedia.",
    permalink: null,
    publishedAt: "2026-12-17T11:45:00.000Z",
  },
  {
    externalPostId: "demo-038",
    authorIdentifier: "andi.wirausaha",
    content:
      "Diskusi: apakah UMKM sekarang wajib punya website atau cukup jualan di media sosial?",
    permalink: null,
    publishedAt: "2026-12-16T08:30:00.000Z",
  },
];

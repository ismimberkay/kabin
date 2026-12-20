export type LanguageDirection = "en-tr" | "tr-en";

export type SpeedLevel = "beginner" | "intermediate" | "conversational" | "fast";

export type TtsEngine = "gemini-lite" | "gemini-flash" | "edge";

export interface SpeedPreset {
  id: SpeedLevel;
  label: string;
  wpmLabel: string;
  targetWpm: number;
  playbackRate: number;
}

export const SPEED_PRESETS: readonly SpeedPreset[] = [
  { id: "beginner", label: "Başlangıç", wpmLabel: "~100 kelime/dk", targetWpm: 100, playbackRate: 0.88 },
  { id: "intermediate", label: "Orta", wpmLabel: "~120 kelime/dk", targetWpm: 120, playbackRate: 1.0 },
  { id: "conversational", label: "Gündelik", wpmLabel: "~145 kelime/dk", targetWpm: 145, playbackRate: 1.08 },
  { id: "fast", label: "Hızlı Konuşmacı", wpmLabel: "~170 kelime/dk", targetWpm: 170, playbackRate: 1.18 },
] as const;

export interface TonePreset {
  id: string;
  label: string;
  description: string;
  promptHint: string;
}

export const TONE_PRESETS: readonly TonePreset[] = [
  {
    id: "diplomatic",
    label: "Diplomatik / Parlamento",
    description: "AB Parlamentosu / BM genel kurul konuşması",
    promptHint: "Measured diplomatic delegate delivering a formal parliamentary floor speech",
  },
  {
    id: "state-address",
    label: "Resmi Devlet Konuşması",
    description: "Zirve / protokol hitabı, dengeli ve otoriter",
    promptHint: "Authoritative head of state delivering a dignified, poised summit address",
  },
  {
    id: "executive",
    label: "Yönetici Brifingi",
    description: "Kurumsal sunum / strateji toplantısı",
    promptHint: "Focused corporate executive delivering a concise strategic boardroom briefing",
  },
  {
    id: "broadcast-anchor",
    label: "Haber Spikeri",
    description: "Net diksiyon, stüdyo haber bülteni",
    promptHint: "Crisp studio news anchor reading a broadcast bulletin with clear articulation",
  },
  {
    id: "academic",
    label: "Akademik Konferans",
    description: "Üniversite dersi / sempozyum sunumu",
    promptHint: "Articulate university professor presenting research at an academic symposium",
  },
  {
    id: "conversational",
    label: "Doğal Söyleşi",
    description: "Podcast / röportaj akışında sıcak, gündelik ton",
    promptHint: "Warm, natural podcast speaker conversing smoothly in an interview setting",
  },
] as const;

export interface SampleSpeech {
  id?: string;
  title: string;
  category?: string;
  estimatedMinutes?: number;
  durationLabel?: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  tonePresetId: string;
  text: string;
}

export const SAMPLE_SPEECH: SampleSpeech = {
  title: "Avrupa Parlamentosu — İklim ve İnsan Hakları (Örnek)",
  language: "en-tr",
  speed: "intermediate",
  tonePresetId: "diplomatic",
  text: [
    "Madam President, honorable members, we gather today at a defining moment for both climate policy and fundamental human rights. Across every region of Europe and the wider world, extreme heat, prolonged drought, and rising seas are no longer distant projections—they are daily realities.",
    "When communities lose access to clean water, stable housing, and reliable food supplies, climate change becomes an immediate human rights crisis. Those who contributed least to global emissions are too often paying the highest price, and our policies must reflect that moral responsibility with clarity.",
    "Therefore, this Parliament must pair ambitious emissions reductions with concrete protections for vulnerable workers and displaced families. Transitioning to clean energy is not merely an environmental target; it is our shared commitment to human dignity, economic fairness, and a secure future for generations to come.",
  ].join("\n\n"),
};

export const SAMPLE_SPEECH_TR: SampleSpeech = {
  title: "İklim ve Adil Dönüşüm Zirvesi (Örnek)",
  language: "tr-en",
  speed: "intermediate",
  tonePresetId: "diplomatic",
  text: [
    "Sayın Başkan, değerli delegeler, bugün iklim direncini güçlendirmek ve adil enerji dönüşümünü hızlandırmak için kritik bir dönemeçte bir araya geldik. Avrupa'dan Akdeniz havzasına kadar pek çok bölgede aşırı sıcak dalgaları, uzun süreli kuraklık ve ani sel felaketleri artık uzak bir öngörü değil; günlük yaşamın doğrudan gerçeği haline geldi.",
    "Temiz suya, güvenli tarımsal üretime ve kesintisiz enerji altyapısına erişim zayıfladığında, iklim krizi aynı zamanda toplumsal eşitsizliği derinleştiren bir kalkınma sorununa dönüşür. Küresel emisyonlarda en düşük paya sahip bölgelerin en ağır bedeli ödemesi kabul edilemez; uluslararası politikalarımız bu sorumluluğu açık ve ölçülebilir hedeflerle karşılamalıdır.",
    "Bu nedenle emisyon azaltım taahhütlerimizi yerel belediyeler, sanayi çalışanları ve genç araştırmacılar için somut destek mekanizmalarıyla birleştirmek zorundayız. Yenilenebilir enerjiye geçiş yalnızca çevresel bir hedef değildir; ekonomik istikrarı koruyan, istihdamı güçlendiren ve gelecek kuşaklara yaşanabilir bir dünya bırakmayı amaçlayan ortak bir uzlaşıdır.",
  ].join("\n\n"),
};

export const SAMPLE_SPEECHES: readonly SampleSpeech[] = [
  {
    id: "eu-industrial-policy-en-tr",
    title: "AB Sanayi Politikası ve Dijital Egemenlik",
    category: "AB Politikaları",
    estimatedMinutes: 4,
    durationLabel: "~4 dk",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "diplomatic",
    text: [
      "Madam President, Commissioner, honorable members of the European Parliament. We convene this afternoon to examine the mid-term review of the European Industrial Competitiveness Framework, a package mobilizing 42.5 billion euros across twenty-seven member states between 2026 and 2030. When this chamber endorsed the original strategy three years ago, industrial electricity prices across the Union stood nearly 68 percent above those of our main transatlantic competitors. Although wholesale markets have stabilized since the winter of 2023, energy-intensive sectors such as steel, chemicals, and glass still report operating costs 34 percent higher than their ten-year historical average.",
      "Let us look candidly at the numbers published last quarter by Eurostat and the European Investment Bank. Industrial output in the euro area contracted by 1.8 percent year-on-year, while capital expenditure in strategic clean-technology manufacturing grew by only 6.4 percent—less than half the pace required to meet our 2030 domestic capacity benchmark of 40 percent. Meanwhile, small and medium-sized enterprises, which account for 99.8 percent of European businesses and employ roughly 85 million citizens, cite regulatory fragmentation and permitting delays averaging nineteen months as the single greatest obstacle to expansion.",
      "If Europe wishes to safeguard both its single market and its social model, we must move beyond fragmented national subsidies. Between 2022 and 2025, temporary state-aid approvals exceeded 730 billion euros, yet nearly 76 percent of that total was concentrated in just three member states. Such asymmetry risks distorting competition within our own borders and weakening economic cohesion across southern and eastern regions. A genuinely European Sovereignty Facility, backed by joint procurement and streamlined forty-five-day fast-track permitting for grid-scale storage and semiconductor fabrication, is therefore indispensable.",
      "Equally urgent is the digital infrastructure pillar of this report. Today, fewer than 14 percent of European enterprises integrate advanced artificial intelligence models into core logistics or quality control, and the Union relies on external suppliers for more than 80 percent of high-bandwidth cloud services. Under the revised directive before us, 11.2 billion euros will be earmarked for sovereign data centers powered by carbon-free baseload electricity, alongside a targeted vocational retraining grant covering 1.6 million industrial workers over the next four fiscal years.",
      "Honorable colleagues, competitiveness and decarbonization are not rival agendas; they are mutually reinforcing pillars of strategic autonomy. By cutting administrative duplication by 25 percent, harmonizing cross-border capital markets, and holding every euro of public funding to strict productivity and climate benchmarks, this Parliament can prove that democratic governance delivers tangible prosperity. I urge the house to adopt the committee report without weakening its binding accountability clauses. Thank you, Madam President.",
    ].join("\n\n"),
  },
  {
    id: "global-economy-defense-en-tr",
    title: "Küresel Ekonomi ve Savunma Güvenliği Brifingi",
    category: "Ekonomi & Savunma",
    estimatedMinutes: 4,
    durationLabel: "~4 dk",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "state-address",
    text: [
      "Excellencies, defense ministers, chiefs of staff, and distinguished guests. Thank you for joining this plenary briefing on the intersection of macroeconomic stability, maritime security, and allied defense readiness. Over the past eighteen months, global policymakers have confronted an unmistakable reality: geopolitical risk is no longer an external variable at the margins of economic forecasting; it sits directly at the center of inflation trajectories, sovereign borrowing costs, and industrial supply chains.",
      "Consider the maritime picture first. Approximately 82 percent of global merchandise trade by volume moves by sea, and nearly 15 percent of international seaborne commerce passes through the Red Sea and Suez corridor. Persistent security disruptions along vital chokepoints forced commercial vessels to reroute around the Cape of Good Hope, extending transit times by ten to fourteen days and lifting spot container freight indices by more than 140 percent during peak quarters. Every week of sustained shipping friction adds measurable upward pressure to European and Mediterranean consumer prices, particularly in pharmaceuticals, precision electronics, and agricultural fertilizers.",
      "Against this backdrop, alliance members have accelerated multi-year defense modernization programs. Across thirty-two allied nations, collective defense expenditure reached an estimated 2.42 percent of combined gross domestic product this fiscal year, up from 1.78 percent just five years ago. More importantly, the share allocated to major equipment procurement, air-defense integration, and research and development climbed above 31 percent. Yet spending money rapidly is not synonymous with generating deterrence. Ammunition production lines, specialized propulsion alloys, and secure microelectronics still suffer from multi-year backlogs that cannot be resolved through short-term emergency contracts alone.",
      "We must also address the cyber and space domains with the same operational rigor applied to naval and land forces. Last year alone, national response centers recorded a 58 percent surge in state-aligned intrusions targeting power substations, port cranes, satellite navigation relays, and undersea telecommunications cables—cables that carry more than 95 percent of intercontinental financial transactions. Protecting critical infrastructure requires real-time intelligence sharing between military commands and private grid operators, backed by mandatory twenty-four-hour incident reporting and redundant satellite backup links.",
      "Finally, fiscal credibility remains the bedrock of long-term national security. With global public debt projected to exceed 96 percent of world GDP by 2028, ministries of finance and ministries of defense must work hand in hand. Multi-national joint procurement, standardized maintenance depots, and transparent industrial offsets can reduce unit acquisition costs by 18 to 22 percent while strengthening domestic engineering ecosystems. Security and economic resilience are two halves of the same equation; if we neglect either, we jeopardize both. Thank you.",
    ].join("\n\n"),
  },
  {
    id: "climate-finance-trade-en-tr",
    title: "İklim Finansmanı ve Uluslararası Ticaret Zirvesi",
    category: "İklim & Ticaret",
    estimatedMinutes: 3.5,
    durationLabel: "~3,5 dk",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "academic",
    text: [
      "Distinguished delegates, trade negotiators, and climate scientists. We meet at a decisive juncture for the global trading system and the Paris Agreement. Over the past decade, the cost of utility-scale solar photovoltaics has fallen by nearly 85 percent, while lithium-ion battery storage packs have declined by more than 78 percent. In economic terms, clean energy has already won the race on marginal generation cost in over two-thirds of the world's major markets.",
      "Yet our transition remains dangerously uneven. While global clean-energy investment surpassed 2.1 trillion dollars last year, less than 15 percent of that capital flowed to emerging and developing economies outside East Asia—regions that represent roughly 60 percent of the global population and account for the fastest-growing electricity demand through 2040. High sovereign risk premiums mean that a wind or solar project in parts of Africa, South Asia, or Latin America often faces a weighted average cost of capital between 11 and 14 percent, compared with 4 to 5 percent in Northern Europe.",
      "At the same time, border carbon adjustment mechanisms are reshaping export competitiveness across heavy industry. Under the phased implementation schedule entering full financial force this year, importers of cement, aluminum, iron, steel, and fertilizers must report embedded emissions verified under harmonized accounting methodologies. For trading partners that invest early in green hydrogen, electric-arc furnaces, and verified renewable power purchase agreements, carbon pricing creates a commercial advantage. For smaller exporters lacking technical certification capacity, however, it risks becoming an unintended non-tariff barrier.",
      "Agriculture and maritime logistics illustrate this tension even more clearly. Global shipping accounts for roughly 2.9 percent of annual greenhouse gas emissions, and the International Maritime Organization's revised fuel-intensity benchmarks will require at least 10 percent zero- or near-zero-emission fuels by 2030. Retrofitting port bunkering facilities for green methanol and ammonia demands coordinated public-private underwriting across Mediterranean, Black Sea, and Atlantic corridors so that developing agricultural exporters are not priced out of perishable food markets by sudden freight surcharges.",
      "To prevent climate policy from fracturing global trade, multilateral development banks must triple concessional de-risking guarantees to at least 120 billion dollars annually by 2029. Currency-hedging facilities, mutual recognition of emissions verification standards, and open licensing for grid-balancing technologies will allow developing exporters to decarbonize without sacrificing industrial employment. Climate solidarity cannot rest on rhetoric alone; it must be written into the architecture of trade finance and customs cooperation. Thank you very much.",
    ].join("\n\n"),
  },
  {
    id: "economy-defense-climate-tr-en",
    title: "Küresel Ekonomi, Savunma ve Yeşil Dönüşüm Zirvesi",
    category: "Ekonomi & Diplomasi",
    estimatedMinutes: 3.5,
    durationLabel: "~3,5 dk",
    language: "tr-en",
    speed: "intermediate",
    tonePresetId: "diplomatic",
    text: [
      "Sayın Başkan, değerli bakanlar, uluslararası kuruluşların kıymetli temsilcileri. Bugün küresel ekonomideki yapısal dönüşümü, bölgesel güvenlik mimarisini ve yeşil sanayi politikalarını ortak bir çerçevede değerlendirmek üzere bir araya gelmiş bulunuyoruz. Son beş yılda yaşanan jeopolitik gerilimler, tedarik zincirlerindeki kırılmalar ve enerji piyasalarındaki sert dalgalanmalar, hiçbir ülkenin ekonomik istikrarı güvenlikten ve iklim direncinden bağımsız biçimde koruyamayacağını açıkça ortaya koymuştur.",
      "Küresel ticaret verilerine baktığımızda, dünya genelinde mal ticaretinin büyüme hızı son iki yılda yüzde 2,6 bandında seyrederken, dijital hizmetler ve yüksek katma değerli mühendislik ihracatı yüzde 8,4 oranında artış kaydetmiştir. Buna karşın finansman maliyetlerinin yüksek seyretmesi ve korumacı ticaret önlemlerinin yaygınlaşması, özellikle gelişmekte olan ekonomilerdeki orta ölçekli üreticiler üzerinde ciddi bir rekabet baskısı oluşturmaktadır. Avrupa Birliği ile Gümrük Birliği çerçevesinde yürütülen ticarette, Sınırda Karbon Düzenleme Mekanizması'nın devreye girmesiyle birlikte demir-çelik, çimento, alüminyum ve gübre sektörlerinde karbon ayak izinin şeffaf biçimde belgelenmesi artık ertelenemez bir zorunluluk haline gelmiştir.",
      "Diğer yandan bölgesel istikrarın ve kritik altyapı güvenliğinin korunması, ekonomik öngörülebilirliğin temel ön koşuludur. Deniz ticaret koridorlarının kesintisiz işlemesi, enerji iletim hatlarının siber saldırılara karşı güçlendirilmesi ve savunma sanayiinde ortak standartlara dayalı üretim kapasitesinin artırılması, müttefik ülkeler arasında daha derin bir eşgüdüm gerektirmektedir. Yerli mühendislik ekosistemlerinin geliştirilmesi, yalnızca savunma harcamalarının etkinliğini artırmakla kalmamakta; aynı zamanda uydu haberleşmesi, yapay zekâ ve otonom sistemler gibi sivil alanlarda da teknoloji transferini hızlandırmaktadır.",
      "İklim finansmanı ve enerji arz güvenliği boyutunda ise somut yatırım rakamları önümüzdeki on yılın yönünü belirleyecektir. Uluslararası Enerji Ajansı verilerine göre elektrik şebekelerinin modernizasyonu ve yenilenebilir enerji depolama kapasitesinin üç katına çıkarılması için 2030 yılına kadar küresel ölçekte yıllık 4,5 trilyon dolarlık sermaye akışına ihtiyaç duyulmaktadır. Akdeniz ve Karadeniz havzasında rüzgâr, güneş ve yeşil hidrojen koridorlarının enterkonnekte hatlarla birbirine bağlanması, hem enerji ithalat bağımlılığını yüzde 30'un üzerinde azaltacak hem de sanayi bölgelerinde öngörülebilir elektrik maliyetleri sağlayacaktır.",
      "Bu dönüşümü kapsayıcı bir kalkınma hamlesine dönüştürmek için önümüzdeki üç yıl içinde üç somut önceliğe odaklanmalıyız. Birincisi, yenilenebilir enerji ve enerji depolama yatırımlarında uzun vadeli yeşil finansman mekanizmalarını genişleterek sanayicimizin dönüşüm maliyetini azaltmak. İkincisi, gümrük süreçlerini tamamen dijitalleştirerek sınır ötesi lojistik sürelerini en az yüzde 25 oranında kısaltmak. Üçüncüsü ise genç mühendislerin, teknik uzmanların ve uluslararası konferans tercümanlarının yeni nesil uzmanlık alanlarına hazırlanması için üniversite-sanayi iş birliğini kurumsallaştırmaktır. Ortak refah ve kalıcı istikrar ancak somut veriye dayalı iş birliğiyle mümkündür. Katılımınız için teşekkür ediyorum.",
    ].join("\n\n"),
  },
  {
    id: "tr-digital-economy-4m",
    title: "Dijital Ekonomi, Siber Dayanıklılık ve Bölgesel Kalkınma Forumu",
    category: "Dijital Ekonomi",
    estimatedMinutes: 3.5,
    durationLabel: "~3,5 dk",
    language: "tr-en",
    speed: "intermediate",
    tonePresetId: "executive",
    text: [
      "Sayın ev sahipleri, saygıdeğer akademisyenler, iş dünyasının ve kamu kurumlarının değerli temsilcileri, Bölgesel Dijital Ekonomi ve Siber Dayanıklılık Forumu'nun açılış oturumunda sizlere hitap etmekten büyük memnuniyet duyuyorum. Küresel ticaretin ağırlık merkezi hızla fiziksel mal akışından yüksek katma değerli dijital hizmetlere, bulut altyapılarına ve veri odaklı üretim modellerine kayıyor.",
      "Rakamlar bu dönüşümün ölçeğini açıkça ortaya koyuyor. Geçtiğimiz yıl itibarıyla küresel hizmet ihracatının yüzde elli dördünden fazlası dijital ağlar üzerinden teslim edildi; sınır ötesi e-ticaret hacmi ise son dört yılda iki katını aşarak üç trilyon dolar eşiğine yaklaştı. Ancak yüksek hızlı fiber bağlantıya, güvenilir veri merkezlerine ve dijital ödeme sistemlerine erişimde bölgeler arasındaki uçurum kapanmadıkça, bu büyümenin kapsayıcı olmasından söz edemeyiz.",
      "Özellikle küçük ve orta ölçekli işletmelerimizin dijital dönüşümü, ekonomik kalkınmamızın kilit halkasını oluşturuyor. Yapılan saha araştırmaları, işletmelerin yüzde altmış ikisinin bulut tabanlı envanter yönetimi, e-fatura entegrasyonu ve temel veri analitiği araçlarına geçmek istediğini, fakat nitelikli teknik personel eksikliği ve başlangıç maliyetleri nedeniyle bu adımı ertelediğini gösteriyor. Bu nedenle sanayi odaları, üniversiteler ve kalkınma ajansları iş birliğinde bölgesel dijital dönüşüm merkezlerinin sayısını önümüzdeki iki yılda iki katına çıkarmayı hedefliyoruz.",
      "Öte yandan dijitalleşmenin hızı, kritik altyapılarımızı hiç olmadığı kadar karmaşık siber tehditlere açık hale getiriyor. Enerji dağıtım şebekeleri, liman otomasyon sistemleri, hastane kayıt veritabanları ve bankacılık altyapısı üzerinde gerçekleştirilen fidye yazılımı saldırıları geçen yıl küresel ölçekte yüzde otuz sekiz artış gösterdi. Tek bir kurumun kendi sınırları içinde aldığı güvenlik önlemi artık yeterli değildir; kamu ve özel sektör arasında gerçek zamanlı tehdit istihbaratı paylaşımı, ortak tatbikatlar ve zorunlu minimum siber hijyen standartları hayati önem taşımaktadır.",
      "Beşeri sermaye yatırımı olmadan hiçbir teknolojik strateji kalıcı olamaz. Meslek liselerinden mühendislik fakültelerine kadar müfredatlarımızı yazılım güvenliği, veri bilimi ve yapay zekâ okuryazarlığı odağında güncellerken, kadınların ve genç girişimcilerin teknoloji ekosistemindeki temsilini güçlendirecek burs ve kuluçka programlarını yaygınlaştırmak zorundayız.",
      "Sözlerimi tamamlarken şunu vurgulamak isterim: Dijital çağda rekabet gücü, yalnızca en yeni yazılımı satın almakla değil, güvenilir altyapı inşa etmek, şeffaf hukuk zemini oluşturmak ve insan kaynağını sürekli geliştirmekle kazanılır. İki gün boyunca sürecek panellerin somut ortaklıklara ve bölgemiz için kalıcı kalkınma projelerine kapı aralamasını diliyor, hepinizi saygıyla selamlıyorum.",
    ].join("\n\n"),
  },
] as const;

export type DevTestSpeechKey = "short" | "medium" | "long";

export const DEV_TEST_SPEECHES: Readonly<Record<DevTestSpeechKey, SampleSpeech>> = {
  short: {
    title: "Kısa Test — Enerji Brifingi (10 sn)",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "executive",
    text: "Good morning, colleagues. Today we adopt three practical measures to modernize regional energy grids and protect households from sudden winter price shocks.",
  },
  medium: SAMPLE_SPEECH,
  long: {
    title: "Uzun Test — Çok Parçalı Zirve Konuşması (~2.5 dk)",
    language: "en-tr",
    speed: "intermediate",
    tonePresetId: "state-address",
    text: [
      "Distinguished delegates, ministers, and partners from across the international community, thank you for convening today to address the future of resilient supply chains, digital infrastructure, and equitable trade.",
      "Over the past five years, global commerce has faced unprecedented disruption. Regional conflicts, extreme weather along critical maritime corridors, and concentrated manufacturing bottlenecks have demonstrated that efficiency without resilience leaves every economy exposed.",
      "In response, governments and industry leaders must build transparent early-warning networks capable of tracking vital inputs before shortages cascade into consumer markets. From medical supplies to clean-energy semiconductors, diversification is not an ideological retreat from trade—it is prudent risk management.",
      "At the same time, rapid advances in artificial intelligence and cross-border data flows require coherent international standards. Citizens expect innovation to expand economic opportunity without eroding privacy, labor protections, or democratic accountability.",
      "Small and medium-sized enterprises deserve particular attention in this transition. Without affordable financing, interoperable customs platforms, and practical technical assistance, smaller exporters risk being left behind by complex compliance regimes.",
      "Let us therefore commit to measurable milestones over the next twenty-four months: modernizing port digitization, expanding joint vocational training, and aligning green industrial standards so that sustainable growth benefits every region fairly.",
    ].join("\n\n"),
  },
};

export interface SourceDocument {
  title: string;
  text: string;
  paragraphs: string[];
  wordCount: number;
}

export interface WordTiming {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TextChunkMeta {
  index: number;
  text: string;
  startChar: number;
  endChar: number;
  weight: number;
  startSec?: number;
  durationSec?: number;
  speechStartSec?: number;
  speechEndSec?: number;
  wordTimings?: WordTiming[];
}

export interface TtsRequest {
  text: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  tone: string;
  engine: TtsEngine;
  model?: string;
  voice?: string;
}

export interface TtsResult {
  cacheKey: string;
  audioPath: string;
  mimeType: string;
  fromCache: boolean;
  engineUsed: string;
  voiceUsed?: string;
  fallbackNotice: string | null;
  chunks: TextChunkMeta[];
}

export interface CacheStats {
  entryCount: number;
  totalBytes: number;
  cacheDir: string;
}

export interface MixSettings {
  originalGain: number;
  translationGain: number;
  syncOffsetMs: number;
  normalize: boolean;
  stereoSplit: boolean;
}

export interface SaveSessionPayload extends MixSettings {
  sourceTitle: string;
  sourceText: string;
  language: LanguageDirection;
  speed: SpeedLevel;
  tone: string;
  engineUsed: string;
  ttsAudioPath: string;
  cleanWavBase64: string;
  mixWavBase64: string;
  durationSec: number;
  voice?: string;
  peekStats?: BoothPeekStats;
  chunks?: TextChunkMeta[];
}

export interface UpdateMixPayload extends MixSettings {
  sessionId: string;
  mixWavBase64: string;
}

export interface SessionMetadata extends MixSettings {
  id: string;
  folderName: string;
  folderPath: string;
  sourceTitle: string;
  attemptNumber: number;
  createdAt: string;
  language: string;
  speed: string;
  tone: string;
  engineUsed: string;
  sourceText: string;
  originalAudioPath: string;
  cleanAudioPath: string;
  mixAudioPath: string;
  durationSec: number;
  voice?: string;
  peekStats?: BoothPeekStats;
  chunks?: TextChunkMeta[];
  selfEvaluation?: SessionSelfEvaluation;
}

export interface BoothPeekStats {
  peekCount: number;
  totalPeekDurationSec: number;
  lastPeekAtSec?: number | null;
}

export interface GlossaryEntry {
  id: string;
  sourceTerm: string;
  targetTerm: string;
  note?: string;
  domain?: string;
  createdAt?: string;
}

export type SessionErrorCategory =
  | "omission"
  | "mistranslation"
  | "number"
  | "terminology"
  | "hesitation"
  | "delivery"
  | "other";

export interface SessionErrorMarker {
  id: string;
  timestampSec: number;
  category: SessionErrorCategory;
  note: string;
}

export interface SessionSelfEvaluation {
  accuracy: number;
  fluency: number;
  terminology: number;
  decalageControl: number;
  notes: string;
  markers: SessionErrorMarker[];
  peekStats?: BoothPeekStats;
  updatedAt?: string;
}

export interface AppSettings {
  geminiApiKey: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  apiKeyInKeyring?: boolean;
  keyringWarning?: string | null;
  defaultGeminiModel: string;
  defaultGeminiVoice: string;
  defaultEdgeVoiceEn: string;
  defaultEdgeVoiceTr: string;
  preferredMicId: string;
  defaultOriginalGain: number;
  defaultTranslationGain: number;
  echoCancellation: boolean;
  autoGainControl: boolean;
  noiseSuppression: boolean;
  hideTextDuringPractice: boolean;
  outputDir: string | null;
  onboardingCompleted: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  geminiApiKey: "",
  hasApiKey: false,
  apiKeyHint: null,
  apiKeyInKeyring: false,
  keyringWarning: null,
  defaultGeminiModel: "gemini-3.8-flash-lite-tts",
  defaultGeminiVoice: "Kore",
  defaultEdgeVoiceEn: "en-US-AndrewMultilingualNeural",
  defaultEdgeVoiceTr: "tr-TR-AhmetNeural",
  preferredMicId: "",
  defaultOriginalGain: 0.3,
  defaultTranslationGain: 0.8,
  echoCancellation: false,
  autoGainControl: false,
  noiseSuppression: false,
  hideTextDuringPractice: true,
  outputDir: null,
  onboardingCompleted: false,
};

export interface ProviderInfo {
  id: string;
  displayName: string;
  supportsCustomTone: boolean;
  requiresApiKey: boolean;
  defaultModel: string | null;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseNotes: string | null;
  status: "up_to_date" | "update_available" | "not_published" | "offline";
  message: string;
}

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export interface DailyUsageStats {
  date: string;
  geminiTtsCalls: number;
  cacheHitsSaved: number;
  geminiTextPolishCalls: number;
  edgeTtsCalls: number;
  rateLimitedToday: boolean;
}

export interface PolishTextRequest {
  text: string;
  language: LanguageDirection;
  tone: string;
}

export interface PolishTextResult {
  text: string;
  mode: "gemini" | "local";
  notice: string | null;
}

export interface RecordingDiagnostics {
  captureEngine: "worklet" | "script-processor";
  sampleRate: number;
  peakLevel: number;
  rmsLevel: number;
  durationSec: number;
  isSilent: boolean;
}

declare global {
  interface ImportMetaEnv {
    readonly DEV: boolean;
    readonly PROD: boolean;
    readonly MODE: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

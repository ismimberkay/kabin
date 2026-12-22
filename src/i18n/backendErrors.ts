import type { UiLanguage } from "./types";

interface ExactMessagePair {
  readonly tr: string;
  readonly en: string;
}

const EXACT_MESSAGES: ReadonlyArray<{ readonly match: string; readonly pair: ExactMessagePair }> = [
  {
    match: "Erişim reddedildi: izin verilmeyen dosya yolu.",
    pair: {
      tr: "Erişim reddedildi: izin verilmeyen dosya yolu.",
      en: "Access denied: file path is not permitted.",
    },
  },
  {
    match: "Erişim reddedildi: izin verilmeyen klasör yolu.",
    pair: {
      tr: "Erişim reddedildi: izin verilmeyen klasör yolu.",
      en: "Access denied: folder path is not permitted.",
    },
  },
  {
    match: "Geçersiz dosya yolu: geçersiz karakter içeriyor.",
    pair: {
      tr: "Geçersiz dosya yolu: geçersiz karakter içeriyor.",
      en: "Invalid file path: contains disallowed characters.",
    },
  },
  {
    match: "Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.",
    pair: {
      tr: "Güvenlik nedeniyle ağ (UNC) veya cihaz yollarına erişilemez.",
      en: "Network (UNC) and device paths are blocked for security.",
    },
  },
  {
    match: "Geçersiz dosya yolu: tam sürücü yolu gereklidir.",
    pair: {
      tr: "Geçersiz dosya yolu: tam sürücü yolu gereklidir.",
      en: "Invalid file path: a full drive path is required.",
    },
  },
  {
    match: "Seçilen yol geçerli bir dosya değil.",
    pair: {
      tr: "Seçilen yol geçerli bir dosya değil.",
      en: "The selected path is not a valid file.",
    },
  },
  {
    match: "Seçilen yol geçerli bir klasör değil.",
    pair: {
      tr: "Seçilen yol geçerli bir klasör değil.",
      en: "The selected path is not a valid folder.",
    },
  },
  {
    match: "Geçersiz dosya adı.",
    pair: {
      tr: "Geçersiz dosya adı.",
      en: "Invalid file name.",
    },
  },
  {
    match: "Gizli dosyalar (nokta ile başlayanlar) okunamaz.",
    pair: {
      tr: "Gizli dosyalar (nokta ile başlayanlar) okunamaz.",
      en: "Hidden files (starting with a dot) cannot be read.",
    },
  },
  {
    match: "Dosya boyutu 25 MB sınırını aşıyor; lütfen daha küçük bir belge seçin.",
    pair: {
      tr: "Dosya boyutu 25 MB sınırını aşıyor; daha küçük bir belge seç.",
      en: "File exceeds the 25 MB limit; choose a smaller document.",
    },
  },
  {
    match: "Belgeden çıkarılan metin 2 MB güvenlik sınırını aşıyor; lütfen daha kısa bir belge seçin.",
    pair: {
      tr: "Belgeden çıkarılan metin 2 MB güvenlik sınırını aşıyor; daha kısa bir belge seç.",
      en: "Extracted text exceeds the 2 MB safety limit; choose a shorter document.",
    },
  },
  {
    match: "File has no extension. Expected .txt, .docx, or .pdf.",
    pair: {
      tr: "Dosya uzantısı bulunamadı. Yalnızca .txt, .docx veya .pdf desteklenir.",
      en: "File has no extension. Expected .txt, .docx, or .pdf.",
    },
  },
  {
    match: "Desteklenmeyen dosya biçimi: yalnızca .txt, .docx veya .pdf seçilebilir.",
    pair: {
      tr: "Desteklenmeyen dosya biçimi: yalnızca .txt, .docx veya .pdf seçilebilir.",
      en: "Unsupported file format: only .txt, .docx, or .pdf files can be selected.",
    },
  },
  {
    match: "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları okunabilir.",
    pair: {
      tr: "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları okunabilir.",
      en: "Unsupported audio format: only .mp3, .wav, .m4a, .ogg, and .flac files are supported.",
    },
  },
  {
    match: "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları seçilebilir.",
    pair: {
      tr: "Desteklenmeyen ses biçimi: yalnızca .mp3, .wav, .m4a, .ogg ve .flac dosyaları seçilebilir.",
      en: "Unsupported audio format: only .mp3, .wav, .m4a, .ogg, and .flac files can be selected.",
    },
  },
  {
    match: "Geçersiz harici ses biçimi: yalnızca .wav, .mp3, .ogg, .m4a ve .flac kaydedilebilir.",
    pair: {
      tr: "Geçersiz harici ses biçimi: yalnızca .wav, .mp3, .ogg, .m4a ve .flac kaydedilebilir.",
      en: "Unsupported external audio format: only .wav, .mp3, .ogg, .m4a, and .flac can be saved.",
    },
  },
  {
    match: "Ses dosyası 150 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "Ses dosyası 150 MB güvenlik sınırını aşıyor.",
      en: "Audio file exceeds the 150 MB safety limit.",
    },
  },
  {
    match: "Kaynak ses dosyası 150 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "Kaynak ses dosyası 150 MB güvenlik sınırını aşıyor.",
      en: "Source audio file exceeds the 150 MB safety limit.",
    },
  },
  {
    match: "Ses verisi 150 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "Ses verisi 150 MB güvenlik sınırını aşıyor.",
      en: "Audio data exceeds the 150 MB safety limit.",
    },
  },
  {
    match: "Kaynak ses dosyası boş.",
    pair: {
      tr: "Kaynak ses dosyası boş.",
      en: "Source audio file is empty.",
    },
  },
  {
    match: "Kaynak metin 2 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "Kaynak metin 2 MB güvenlik sınırını aşıyor.",
      en: "Source script exceeds the 2 MB safety limit.",
    },
  },
  {
    match: "DOCX belgesinin açılmış XML boyutu 20 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "DOCX belgesinin açılmış XML boyutu 20 MB güvenlik sınırını aşıyor.",
      en: "Expanded DOCX XML exceeds the 20 MB safety limit.",
    },
  },
  {
    match: "DOCX ilişki dosyası (_rels/.rels) 1 MB güvenlik sınırını aşıyor.",
    pair: {
      tr: "DOCX ilişki dosyası (_rels/.rels) 1 MB güvenlik sınırını aşıyor.",
      en: "DOCX relationships file (_rels/.rels) exceeds the 1 MB safety limit.",
    },
  },
  {
    match: "Invalid DOCX officeDocument relationship target.",
    pair: {
      tr: "DOCX belgesindeki ana dosya bağlantısı geçersiz.",
      en: "Invalid DOCX officeDocument relationship target.",
    },
  },
  {
    match: "DOCX relationship target contains disallowed '..' traversal.",
    pair: {
      tr: "DOCX belgesi güvenlik açısından izin verilmeyen dosya yolu içeriyor.",
      en: "DOCX relationship target contains a disallowed path traversal.",
    },
  },
  {
    match: "DOCX officeDocument relationship target is empty.",
    pair: {
      tr: "DOCX belgesindeki ana dosya bağlantısı boş.",
      en: "DOCX officeDocument relationship target is empty.",
    },
  },
  {
    match: "Missing word/document.xml and no officeDocument relationship in _rels/.rels.",
    pair: {
      tr: "DOCX belgesinde metin içeriği (word/document.xml) bulunamadı.",
      en: "Missing word/document.xml and no officeDocument relationship in _rels/.rels.",
    },
  },
  {
    match: "PDF dosyası güvenli şekilde çözümlenemedi (bozuk veya aşırı karmaşık yapı).",
    pair: {
      tr: "PDF dosyası güvenli şekilde çözümlenemedi (bozuk veya aşırı karmaşık yapı).",
      en: "Could not safely parse the PDF file (corrupted or overly complex structure).",
    },
  },
  {
    match: "PDF dosyası boş veya geçersiz.",
    pair: {
      tr: "PDF dosyası boş veya geçersiz.",
      en: "PDF file is empty or invalid.",
    },
  },
  {
    match: "PDF dosyası okunamadı; geçerli bir PDF başlığı bulunamadı.",
    pair: {
      tr: "PDF dosyası okunamadı; geçerli bir PDF başlığı bulunamadı.",
      en: "Could not read PDF file; no valid PDF header was found.",
    },
  },
  {
    match: "PDF dosyası bozuk veya aşırı uzun dizge (literal string) içeriyor.",
    pair: {
      tr: "PDF dosyası bozuk veya aşırı uzun dizge içeriyor.",
      en: "PDF file is corrupted or contains an oversized literal string.",
    },
  },
  {
    match: "PDF dosyası bozuk; kapatılmamış dizge (literal string) içeriyor.",
    pair: {
      tr: "PDF dosyası bozuk; kapatılmamış dizge içeriyor.",
      en: "PDF file is corrupted; contains an unterminated literal string.",
    },
  },
  {
    match: "PDF dosyası aşırı akış boyutu içeriyor.",
    pair: {
      tr: "PDF dosyası aşırı akış boyutu içeriyor.",
      en: "PDF file contains an oversized stream.",
    },
  },
  {
    match: "PDF dosyası geçersiz akış uzunluğu içeriyor.",
    pair: {
      tr: "PDF dosyası geçersiz akış uzunluğu içeriyor.",
      en: "PDF file contains an invalid stream length.",
    },
  },
  {
    match: "PDF dosyası güvenlik sınırını aşan sayıda akış içeriyor.",
    pair: {
      tr: "PDF dosyası güvenlik sınırını aşan sayıda akış içeriyor.",
      en: "PDF file exceeds the maximum allowed stream count.",
    },
  },
  {
    match: "PDF metni biçimlendirilemedi.",
    pair: {
      tr: "PDF metni biçimlendirilemedi.",
      en: "Could not format extracted PDF text.",
    },
  },
  {
    match: "Belge okuma kuyruğu kullanılamıyor.",
    pair: {
      tr: "Belge okuma kuyruğu kullanılamıyor.",
      en: "Document reader queue is unavailable.",
    },
  },
  {
    match: "Belge okuma zaman aşımına uğradı (20 sn); dosya çok karmaşık veya bozuk olabilir.",
    pair: {
      tr: "Belge okuma zaman aşımına uğradı (20 sn); dosya çok karmaşık veya bozuk olabilir.",
      en: "Document reading timed out (20s); the file may be too complex or corrupted.",
    },
  },
  {
    match: "Dosya seçim penceresi beklenmedik şekilde kapandı.",
    pair: {
      tr: "Dosya seçim penceresi beklenmedik şekilde kapandı.",
      en: "File picker closed unexpectedly.",
    },
  },
  {
    match: "Ses dosyası seçim penceresi beklenmedik şekilde kapandı.",
    pair: {
      tr: "Ses dosyası seçim penceresi beklenmedik şekilde kapandı.",
      en: "Audio file picker closed unexpectedly.",
    },
  },
  {
    match: "Klasör seçim penceresi beklenmedik şekilde kapandı.",
    pair: {
      tr: "Klasör seçim penceresi beklenmedik şekilde kapandı.",
      en: "Folder picker closed unexpectedly.",
    },
  },
  {
    match: "Seslendirilecek metin boş olamaz.",
    pair: {
      tr: "Seslendirilecek metin boş olamaz.",
      en: "Speech script cannot be empty.",
    },
  },
  {
    match: "Düzenlenecek metin boş olamaz.",
    pair: {
      tr: "Düzenlenecek metin boş olamaz.",
      en: "Script to edit cannot be empty.",
    },
  },
  {
    match: "Metin parçalanamadı.",
    pair: {
      tr: "Metin parçalanamadı.",
      en: "Could not split the script into chunks.",
    },
  },
  {
    match: "Edge TTS sağlayıcısı kayıtlı değil.",
    pair: {
      tr: "Edge seslendirme sağlayıcısı kayıtlı değil.",
      en: "Edge TTS provider is not registered.",
    },
  },
  {
    match: "Gemini seslerini önizlemek için önce API anahtarını gir.",
    pair: {
      tr: "Gemini seslerini önizlemek için önce API anahtarını gir.",
      en: "Enter your API key first to preview Gemini voices.",
    },
  },
  {
    match: "Gemini API anahtarı kayıtlı değil; anahtarsız Edge TTS kullanıldı (özel karakter tonları uygulanmaz).",
    pair: {
      tr: "Gemini API anahtarı kayıtlı değil; anahtarsız Edge Seslendirme kullanıldı (konuşmacı profilleri uygulanmaz).",
      en: "No Gemini API key saved; switched to keyless Edge TTS (custom speaker profiles are unavailable).",
    },
  },
  {
    match: "Gemini API anahtarı kayıtlı değil; anahtarsız Edge Seslendirme kullanıldı (konuşmacı profilleri uygulanmaz).",
    pair: {
      tr: "Gemini API anahtarı kayıtlı değil; anahtarsız Edge Seslendirme kullanıldı (konuşmacı profilleri uygulanmaz).",
      en: "No Gemini API key saved; switched to keyless Edge TTS (custom speaker profiles are unavailable).",
    },
  },
  {
    match: "Gemini ücretsiz kullanım sınırına ulaşıldı; ücretsiz Edge sesine geçildi. Ses kalitesi ve konuşmacı tonlarında farklılık olabilir.",
    pair: {
      tr: "Gemini ücretsiz kullanım sınırına ulaşıldı; ücretsiz Edge sesine geçildi. Ses kalitesi ve konuşmacı profillerinde farklılık olabilir.",
      en: "Gemini free tier limit reached; switched to free Edge TTS. Voice quality and speaker profiles may differ.",
    },
  },
  {
    match: "Gemini TTS toplam ses boyutu 150 MB güvenlik sınırını aştı; metni daha kısa bölümlere ayırarak tekrar dene.",
    pair: {
      tr: "Gemini TTS toplam ses boyutu 150 MB güvenlik sınırını aştı; metni daha kısa bölümlere ayırarak tekrar dene.",
      en: "Total Gemini TTS audio exceeded the 150 MB safety limit; split the script into shorter sections and try again.",
    },
  },
  {
    match: "Gemini produced no audio segments.",
    pair: {
      tr: "Gemini herhangi bir ses parçası üretmedi.",
      en: "Gemini produced no audio segments.",
    },
  },
  {
    match: "Gemini produced an empty PCM audio segment.",
    pair: {
      tr: "Gemini boş bir ses parçası döndürdü.",
      en: "Gemini returned an empty PCM audio segment.",
    },
  },
  {
    match: "Gemini response contained no candidate parts.",
    pair: {
      tr: "Gemini yanıtında ses verisi bulunamadı.",
      en: "Gemini response contained no audio candidate parts.",
    },
  },
  {
    match: "Gemini API key is not configured.",
    pair: {
      tr: "Gemini API anahtarı yapılandırılmamış.",
      en: "Gemini API key is not configured.",
    },
  },
  {
    match: "Gemini API key contains invalid header characters.",
    pair: {
      tr: "Gemini API anahtarı geçersiz karakterler içeriyor.",
      en: "Gemini API key contains invalid characters.",
    },
  },
  {
    match: "No text chunks provided for Gemini synthesis.",
    pair: {
      tr: "Gemini seslendirme için metin parçası sağlanmadı.",
      en: "No text chunks were provided for Gemini synthesis.",
    },
  },
  {
    match: "No text chunks provided for Edge TTS synthesis.",
    pair: {
      tr: "Edge seslendirme için metin parçası sağlanmadı.",
      en: "No text chunks were provided for Edge TTS synthesis.",
    },
  },
  {
    match: "Edge TTS produced no audio bytes.",
    pair: {
      tr: "Edge seslendirme servisi ses verisi üretmedi.",
      en: "Edge TTS produced no audio data.",
    },
  },
  {
    match: "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarınızı girin.",
    pair: {
      tr: "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.",
      en: "Keyless editing only applies basic paragraph and formatting cleanup; add a free Gemini key in 1 minute for speaker-matched refinement.",
    },
  },
  {
    match: "Anahtarsız temizlik yalnızca temel paragraf ve biçim düzenlemesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.",
    pair: {
      tr: "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.",
      en: "Keyless editing only applies basic paragraph and formatting cleanup; add a free Gemini key in 1 minute for speaker-matched refinement.",
    },
  },
  {
    match: "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.",
    pair: {
      tr: "Anahtarsız düzenleme yalnızca temel paragraf ve biçim düzeltmesi yapar; konuşmacı profiline uygun en iyi sonuç için 1 dakikada ücretsiz Gemini anahtarını gir.",
      en: "Keyless editing only applies basic paragraph and formatting cleanup; add a free Gemini key in 1 minute for speaker-matched refinement.",
    },
  },
  {
    match: "İzin verilmeyen harici bağlantı: yalnızca Google AI Studio API sayfası ve Kabin sürüm sayfaları açılabilir.",
    pair: {
      tr: "İzin verilmeyen harici bağlantı: yalnızca Google AI Studio API sayfası ve Kabin sürüm sayfaları açılabilir.",
      en: "External URL blocked: only Google AI Studio API and Kabin release pages can be opened.",
    },
  },
  {
    match: "API anahtarı boş olamaz.",
    pair: {
      tr: "API anahtarı boş olamaz.",
      en: "API key cannot be empty.",
    },
  },
  {
    match: "API anahtarı geçersiz karakter içeriyor (boşluk, satır sonu veya görünmeyen karakter kullanılamaz).",
    pair: {
      tr: "API anahtarı geçersiz karakter içeriyor (boşluk, satır sonu veya görünmeyen karakter kullanılamaz).",
      en: "API key contains invalid characters (spaces, line breaks, and non-ASCII characters are not allowed).",
    },
  },
  {
    match: "Çıktı klasörü boş olamaz.",
    pair: {
      tr: "Kayıt klasörü boş olamaz.",
      en: "Output folder cannot be empty.",
    },
  },
  {
    match: "Geçersiz çıktı klasörü (sistem veya kök dizini kullanılamaz).",
    pair: {
      tr: "Geçersiz kayıt klasörü (sistem veya kök dizini kullanılamaz).",
      en: "Invalid output folder (system or root directories cannot be used).",
    },
  },
  {
    match: "Geçersiz varsayılan orijinal ses seviyesi (0.0 ile 2.0 arasında sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz varsayılan orijinal ses seviyesi (0,0 ile 2,0 arasında olmalıdır).",
      en: "Invalid default original gain (must be a finite number between 0.0 and 2.0).",
    },
  },
  {
    match: "Geçersiz varsayılan çeviri ses seviyesi (0.0 ile 2.0 arasında sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz varsayılan çeviri ses seviyesi (0,0 ile 2,0 arasında olmalıdır).",
      en: "Invalid default translation gain (must be a finite number between 0.0 and 2.0).",
    },
  },
  {
    match: "Geçersiz ses seviyesi değeri (sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz ses seviyesi değeri.",
      en: "Invalid audio gain value.",
    },
  },
  {
    match: "Geçersiz süre değeri (sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz süre değeri.",
      en: "Invalid duration value.",
    },
  },
  {
    match: "Geçersiz metin önizleme süresi değeri.",
    pair: {
      tr: "Geçersiz metne göz atma süresi değeri.",
      en: "Invalid peek duration value.",
    },
  },
  {
    match: "Geçersiz zamanlama verisi (sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz zamanlama verisi.",
      en: "Invalid timing metadata.",
    },
  },
  {
    match: "Geçersiz kelime zamanlaması (sonlu bir sayı olmalıdır).",
    pair: {
      tr: "Geçersiz kelime zamanlaması.",
      en: "Invalid word timing metadata.",
    },
  },
  {
    match: "Session ID cannot be empty",
    pair: {
      tr: "Oturum kimliği boş olamaz.",
      en: "Session ID cannot be empty.",
    },
  },
  {
    match: "Oturum silme görevi beklenmedik şekilde sonlandı.",
    pair: {
      tr: "Oturum silme görevi beklenmedik şekilde sonlandı.",
      en: "Session trash operation terminated unexpectedly.",
    },
  },
  {
    match: "Attempt counter overflowed while reserving session directory.",
    pair: {
      tr: "Oturum klasörü oluşturulurken deneme sayacı sınırına ulaşıldı.",
      en: "Attempt counter overflowed while reserving session directory.",
    },
  },
  {
    match: "Failed to reserve unique session directory after too many collisions.",
    pair: {
      tr: "Benzersiz oturum klasörü oluşturulamadı.",
      en: "Could not reserve a unique session directory.",
    },
  },
  {
    match: "Cache file extension cannot be empty",
    pair: {
      tr: "Önbellek dosya uzantısı boş olamaz.",
      en: "Cache file extension cannot be empty.",
    },
  },
  {
    match: "Henüz yayınlanmış bir sürüm bulunamadı.",
    pair: {
      tr: "Henüz yayınlanmış bir sürüm bulunamadı.",
      en: "No published release found yet.",
    },
  },
  {
    match: "Uygulama güncel.",
    pair: {
      tr: "Uygulama güncel.",
      en: "Kabin is up to date.",
    },
  },
  {
    match: "Güncelleme bilgisi okunamadı. Daha sonra tekrar dene.",
    pair: {
      tr: "Güncelleme bilgisi okunamadı. Daha sonra tekrar dene.",
      en: "Could not read update info. Try again later.",
    },
  },
  {
    match: "Yayınlanan sürüm numarası çözümlenemedi.",
    pair: {
      tr: "Yayınlanan sürüm numarası çözümlenemedi.",
      en: "Could not parse the published release version.",
    },
  },
  {
    match: "Güncelleme istemcisi başlatılamadı.",
    pair: {
      tr: "Güncelleme istemcisi başlatılamadı.",
      en: "Could not initialize the update client.",
    },
  },
  {
    match: "Güncelleme sunucusuna ulaşılamadı. İnternet bağlantını kontrol et.",
    pair: {
      tr: "Güncelleme sunucusuna ulaşılamadı. İnternet bağlantını kontrol et.",
      en: "Could not reach the update server. Check your internet connection.",
    },
  },
  {
    match: "Güncelleme bilgisi şu an alınamadı. Daha sonra tekrar dene.",
    pair: {
      tr: "Güncelleme bilgisi şu an alınamadı. Daha sonra tekrar dene.",
      en: "Could not fetch update info right now. Try again later.",
    },
  },
  {
    match: "Güncelleme yanıtı güvenlik boyut sınırını aşıyor.",
    pair: {
      tr: "Güncelleme yanıtı güvenlik boyut sınırını aşıyor.",
      en: "Update response exceeded the safety size limit.",
    },
  },
  {
    match: "Güncelleme yanıtı okunamadı. Daha sonra tekrar dene.",
    pair: {
      tr: "Güncelleme yanıtı okunamadı. Daha sonra tekrar dene.",
      en: "Could not read update response. Try again later.",
    },
  },
];

interface PatternRule {
  readonly regex: RegExp;
  readonly format: (match: RegExpMatchArray, lang: UiLanguage) => string;
}

const PATTERN_RULES: readonly PatternRule[] = [
  {
    regex: /^OS keyring unavailable \((.+)\); API key was saved to the local settings file\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `OS keychain unavailable (${m[1]}); API key was saved to the local settings file.`
        : `İşletim sistemi kasasına erişilemedi (${m[1]}); API anahtarı yerel ayar dosyasına kaydedildi.`,
  },
  {
    regex: /^OS keyring unavailable \((.+)\); API key remains in local settings file\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `OS keychain unavailable (${m[1]}); API key remains in the local settings file.`
        : `İşletim sistemi kasasına erişilemedi (${m[1]}); API anahtarı yerel ayar dosyasında kalmaya devam ediyor.`,
  },
  {
    regex: /^OS keyring unavailable \((.+)\); stored API key could not be read\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `OS keychain unavailable (${m[1]}); stored API key could not be read.`
        : `İşletim sistemi kasasına erişilemedi (${m[1]}); kayıtlı API anahtarı okunamadı.`,
  },
  {
    regex: /^API key was migrated to OS keyring, but local settings file could not be scrubbed \((.+)\)\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `API key was migrated to the OS keychain, but the local settings file could not be scrubbed (${m[1]}).`
        : `API anahtarı işletim sistemi kasasına taşındı, ancak yerel ayar dosyasından temizlenemedi (${m[1]}).`,
  },
  {
    regex: /^API key was migrated to OS keyring, but scrubbed settings could not be serialized \((.+)\)\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `API key was migrated to the OS keychain, but scrubbed settings could not be saved (${m[1]}).`
        : `API anahtarı işletim sistemi kasasına taşındı, ancak temizlenen ayarlar kaydedilemedi (${m[1]}).`,
  },
  {
    regex: /^Failed to initialize OS keyring entry: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to initialize OS keychain entry: ${m[1]}`
        : `İşletim sistemi kasası başlatılamadı: ${m[1]}`,
  },
  {
    regex: /^Failed to read secret from OS keyring: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to read API key from OS keychain: ${m[1]}`
        : `İşletim sistemi kasasından anahtar okunamadı: ${m[1]}`,
  },
  {
    regex: /^Failed to store secret in OS keyring: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to store API key in OS keychain: ${m[1]}`
        : `API anahtarı işletim sistemi kasasına kaydedilemedi: ${m[1]}`,
  },
  {
    regex: /^Failed to delete secret from OS keyring: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to delete API key from OS keychain: ${m[1]}`
        : `API anahtarı işletim sistemi kasasından silinemedi: ${m[1]}`,
  },
  {
    regex: /^Gemini metin servisi yanıt vermedi \((.+)\); temel yerel paragraf ve biçim temizliği uygulandı\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Gemini text service did not respond (${m[1]}); basic local paragraph and formatting cleanup was applied.`
        : `Gemini metin servisi yanıt vermedi (${m[1]}); temel yerel paragraf ve biçim düzenlemesi uygulandı.`,
  },
  {
    regex: /^Gemini API anahtarı geçersiz veya yetkisiz: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Gemini API key is invalid or unauthorized: ${m[1]}`
        : `Gemini API anahtarı geçersiz veya yetkisiz: ${m[1]}`,
  },
  {
    regex: /^Gemini TTS hatası: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Gemini TTS error: ${m[1]}`
        : `Gemini seslendirme hatası: ${m[1]}`,
  },
  {
    regex: /^Edge TTS seslendirme başarısız: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Edge TTS synthesis failed: ${m[1]}`
        : `Edge seslendirme başarısız: ${m[1]}`,
  },
  {
    regex: /^Edge TTS timed out after (\d+)s on chunk (\d+)\.?(.*)$/,
    format: (m, lang) => {
      const suggestFast = /switching to a faster standard voice/i.test(m[3] ?? "");
      if (lang === "en") {
        return suggestFast
          ? `Edge TTS timed out after ${m[1]}s on chunk ${m[2]}. Try switching to a faster standard voice (Aria, Guy, Jenny, Ryan, or Sonia).`
          : `Edge TTS timed out after ${m[1]}s on chunk ${m[2]}. Please try again or pick another Edge voice.`;
      }
      return suggestFast
        ? `Edge seslendirme ${m[2]}. parçada ${m[1]} sn sonra zaman aşımına uğradı. Daha hızlı standart bir sese (Aria, Guy, Jenny, Ryan veya Sonia) geçmeyi dene.`
        : `Edge seslendirme ${m[2]}. parçada ${m[1]} sn sonra zaman aşımına uğradı. Tekrar dene veya başka bir Edge sesi seç.`;
    },
  },
  {
    regex: /^Edge TTS failed on chunk (\d+) after (\d+) attempts: (.+?)\.?(?:\s*Try switching to a faster standard voice.*)?$/,
    format: (m, lang) => {
      const rawErr = m[3] ?? "";
      const isEmptyAudio = /no audio frames/i.test(rawErr);
      const isDisconnect = /connection reset|reset without closing|eof|broken pipe|connection closed|os error 54|os error 10054/i.test(rawErr);
      if (lang === "en") {
        if (isEmptyAudio) {
          return `Edge TTS returned no audio on chunk ${m[1]} after ${m[2]} attempts. Try switching to a faster standard voice (Aria, Guy, Jenny, Ryan, or Sonia).`;
        }
        if (isDisconnect) {
          return `Edge TTS connection dropped repeatedly on chunk ${m[1]} (${m[2]} attempts). Check your connection or switch to a faster standard voice (Aria, Guy, Jenny, Ryan, or Sonia).`;
        }
        return `Edge TTS failed on chunk ${m[1]} after ${m[2]} attempts: ${rawErr}`;
      }
      if (isEmptyAudio) {
        return `Edge sunucusu ${m[1]}. parçada ${m[2]} denemede ses verisi döndürmedi. Daha hızlı standart bir sese (Aria, Guy, Jenny, Ryan veya Sonia) geçmeyi dene.`;
      }
      if (isDisconnect) {
        return `Edge bağlantısı ${m[1]}. parçada art arda koptu (${m[2]} deneme). İnternet bağlantını kontrol et veya daha hızlı standart bir sese (Aria, Guy, Jenny, Ryan veya Sonia) geç.`;
      }
      return `Edge seslendirme ${m[1]}. parçada ${m[2]} denemeden sonra başarısız oldu: ${rawErr}`;
    },
  },
  {
    regex: /^Edge TTS failed on chunk (\d+): (.+)$/,
    format: (m, lang) => {
      const rawErr = m[2] ?? "";
      const isDisconnect = /connection reset|reset without closing|eof|broken pipe|connection closed|os error 54|os error 10054/i.test(rawErr);
      if (lang === "en") {
        return isDisconnect
          ? `Edge TTS connection dropped on chunk ${m[1]}. Please try again or switch to another voice.`
          : `Edge TTS failed on chunk ${m[1]}: ${rawErr}`;
      }
      return isDisconnect
        ? `Edge bağlantısı ${m[1]}. parçada kesildi. Tekrar dene veya başka bir ses seç.`
        : `Edge seslendirme ${m[1]}. parçada başarısız oldu: ${rawErr}`;
    },
  },
  {
    regex: /^Yeni sürüm mevcut: v(.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `New version available: v${m[1]}`
        : `Yeni sürüm mevcut: v${m[1]}`,
  },
  {
    regex: /^Unsupported file format '\.([^']+)'\. Expected \.txt, \.docx, or \.pdf\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Unsupported file format '.${m[1]}'. Expected .txt, .docx, or .pdf.`
        : `Desteklenmeyen dosya biçimi '.${m[1]}'. Yalnızca .txt, .docx veya .pdf desteklenir.`,
  },
  {
    regex: /^Desteklenmeyen dosya biçimi '\.([^']+)': yalnızca \.txt, \.docx veya \.pdf seçilebilir\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Unsupported file format '.${m[1]}': only .txt, .docx, or .pdf files can be selected.`
        : `Desteklenmeyen dosya biçimi '.${m[1]}': yalnızca .txt, .docx veya .pdf seçilebilir.`,
  },
  {
    regex: /^Failed to decode text file as UTF-8: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to decode text file as UTF-8: ${m[1]}`
        : `Metin dosyası UTF-8 olarak çözümlenemedi: ${m[1]}`,
  },
  {
    regex: /^Failed to open DOCX archive: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to open DOCX archive: ${m[1]}`
        : `DOCX arşivi açılamadı: ${m[1]}`,
  },
  {
    regex: /^Invalid DOCX XML: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Invalid DOCX XML: ${m[1]}`
        : `Geçersiz DOCX XML yapısı: ${m[1]}`,
  },
  {
    regex: /^Seslendirilecek metin (\d+) karakter sınırını aşıyor\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Speech script exceeds the ${m[1]} character limit.`
        : `Seslendirilecek metin ${m[1]} karakter sınırını aşıyor.`,
  },
  {
    regex: /^Düzenlenecek metin (\d+) karakter sınırını aşıyor\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Script exceeds the ${m[1]} character limit.`
        : `Düzenlenecek metin ${m[1]} karakter sınırını aşıyor.`,
  },
  {
    regex: /^Ton açıklaması (\d+) karakter sınırını aşıyor\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `Tone description exceeds the ${m[1]} character limit.`
        : `Konuşmacı profili açıklaması ${m[1]} karakter sınırını aşıyor.`,
  },
  {
    regex: /^API anahtarı çok uzun \(en fazla (\d+) karakter olabilir\)\.$/,
    format: (m, lang) =>
      lang === "en"
        ? `API key is too long (maximum ${m[1]} characters).`
        : `API anahtarı çok uzun (en fazla ${m[1]} karakter olabilir).`,
  },
  {
    regex: /^Session not found: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Session not found: ${m[1]}`
        : `Oturum bulunamadı: ${m[1]}`,
  },
  {
    regex: /^Failed to move session to Recycle Bin: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to move session to Recycle Bin: ${m[1]}`
        : `Oturum çöp kutusuna taşınamadı: ${m[1]}`,
  },
  {
    regex: /^Desteklenmeyen TTS sağlayıcısı: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Unsupported TTS provider: ${m[1]}`
        : `Desteklenmeyen seslendirme sağlayıcısı: ${m[1]}`,
  },
  {
    regex: /^Klasör açılamadı: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Could not open folder: ${m[1]}`
        : `Klasör açılamadı: ${m[1]}`,
  },
  {
    regex: /^Harici bağlantı açılamadı: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Could not open external link: ${m[1]}`
        : `Harici bağlantı açılamadı: ${m[1]}`,
  },
  {
    regex: /^Geçersiz çıktı klasörü \(sistem veya kök dizini kullanılamaz\): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Invalid output folder (system or root directory cannot be used): ${m[1]}`
        : `Geçersiz kayıt klasörü (sistem veya kök dizini kullanılamaz): ${m[1]}`,
  },
  {
    regex: /^Geçersiz çıktı klasörü \(kök dizini kullanılamaz\): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Invalid output folder (root directory cannot be used): ${m[1]}`
        : `Geçersiz kayıt klasörü (kök dizini kullanılamaz): ${m[1]}`,
  },
  {
    regex: /^Çıktı klasörü mutlak \(tam\) bir yol olmalıdır: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Output folder must be an absolute path: ${m[1]}`
        : `Kayıt klasörü tam bir dosya yolu olmalıdır: ${m[1]}`,
  },
  {
    regex: /^Çıktı klasörü '\.\.' üst dizin geçişi içeremez: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Output folder cannot contain '..' traversal: ${m[1]}`
        : `Kayıt klasörü '..' üst dizin geçişi içeremez: ${m[1]}`,
  },
  {
    regex: /^Çıktı yolu bir klasör olmalıdır: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Output path must be a folder: ${m[1]}`
        : `Kayıt yolu bir klasör olmalıdır: ${m[1]}`,
  },
  {
    regex: /^Dosya bulunamadı veya erişilemedi \((.+)\): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `File not found or inaccessible (${m[1]}): ${m[2]}`
        : `Dosya bulunamadı veya erişilemedi (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Dosya açılamadı \((.+)\): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Could not open file (${m[1]}): ${m[2]}`
        : `Dosya açılamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Dosya okunamadı \((.+)\): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Could not read file (${m[1]}): ${m[2]}`
        : `Dosya okunamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^PDF dosyası okunamadı: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Could not read PDF file: ${m[1]}`
        : `PDF dosyası okunamadı: ${m[1]}`,
  },
  {
    regex: /^Güvenlik nedeniyle hassas sistem\/kimlik klasörlerinden dosya okunamaz: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Files inside sensitive system or credential directories cannot be read: ${m[1]}`
        : `Güvenlik nedeniyle hassas sistem/kimlik klasörlerinden dosya okunamaz: ${m[1]}`,
  },
  {
    regex: /^Güvenlik nedeniyle gizli klasörlerden dosya okunamaz: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Files inside hidden folders cannot be read for security: ${m[1]}`
        : `Güvenlik nedeniyle gizli klasörlerden dosya okunamaz: ${m[1]}`,
  },
  {
    regex: /^Erişim reddedildi: hassas dizin altındaki dosyalar okunamaz: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Access denied: files inside sensitive directories cannot be read: ${m[1]}`
        : `Erişim reddedildi: hassas dizin altındaki dosyalar okunamaz: ${m[1]}`,
  },
  {
    regex: /^Erişim reddedildi: gizli dosya veya klasörler okunamaz: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Access denied: hidden files or folders cannot be read: ${m[1]}`
        : `Erişim reddedildi: gizli dosya veya klasörler okunamaz: ${m[1]}`,
  },
  {
    regex: /^Failed to read cache directory (.+): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to read cache directory ${m[1]}: ${m[2]}`
        : `Önbellek klasörü okunamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Failed to remove cached file (.+): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to remove cached file ${m[1]}: ${m[2]}`
        : `Önbellek dosyası silinemedi (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Failed to create config directory (.+): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to create config directory ${m[1]}: ${m[2]}`
        : `Ayar klasörü oluşturulamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Failed to serialize settings: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to save settings: ${m[1]}`
        : `Ayarlar kaydedilemedi: ${m[1]}`,
  },
  {
    regex: /^Failed to decode base64 audio: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to decode audio data: ${m[1]}`
        : `Ses verisi çözümlenemedi: ${m[1]}`,
  },
  {
    regex: /^Failed to create sessions directory (.+): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to create sessions directory ${m[1]}: ${m[2]}`
        : `Oturum klasörü oluşturulamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Failed to read sessions directory (.+): (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to read sessions directory ${m[1]}: ${m[2]}`
        : `Oturum klasörü okunamadı (${m[1]}): ${m[2]}`,
  },
  {
    regex: /^Gemini HTTP request failed: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Gemini request failed: ${m[1]}`
        : `Gemini isteği başarısız oldu: ${m[1]}`,
  },
  {
    regex: /^Gemini HTTP retry failed: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Gemini retry request failed: ${m[1]}`
        : `Gemini yeniden deneme isteği başarısız oldu: ${m[1]}`,
  },
  {
    regex: /^Failed to parse Gemini JSON response: (.+)$/,
    format: (m, lang) =>
      lang === "en"
        ? `Failed to parse Gemini response: ${m[1]}`
        : `Gemini yanıtı ayrıştırılamadı: ${m[1]}`,
  },
  {
    regex: /^Invalid Gemini model identifier: '(.+)'$/,
    format: (m, lang) =>
      lang === "en"
        ? `Invalid Gemini model identifier: '${m[1]}'`
        : `Geçersiz Gemini model kimliği: '${m[1]}'`,
  },
];

const EXACT_MAP = new Map<string, ExactMessagePair>(
  EXACT_MESSAGES.map((item) => [item.match, item.pair]),
);

export function localizeBackendMessage(raw: string, lang: UiLanguage): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return raw;
  }

  const exact = EXACT_MAP.get(trimmed);
  if (exact) {
    return exact[lang];
  }

  for (const rule of PATTERN_RULES) {
    const matched = trimmed.match(rule.regex);
    if (matched) {
      return rule.format(matched, lang);
    }
  }

  return raw;
}

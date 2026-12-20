# Kabin — Simultane Çeviri Pratik ve Simülasyon Uygulaması Tasarımı

## Amaç ve Kapsam
Kabin, simultane çeviri eğitimi için hazırlanmış yerel bir masaüstü uygulamasıdır (Tauri v2: React 19 + TypeScript strict + ince Rust arka uç). Kullanıcının yüklediği veya yapıştırdığı metni seçilen dil, hız ve konuşmacı tonunda seslendirir; geri sayım sonrası konuşma sesi ile mikrofon kaydını eşzamanlı başlatır; bitişte hem temiz çeviri sesini hem de üst üste bindirilmiş simülasyon miksini düzenli şekilde saklar.

## Temel Kararlar
- **Diller:** Çift yönlü `EN → TR` (varsayılan, Amerikan İngilizcesi) ve `TR → EN`.
- **Metin girişi:** `.txt`, `.docx` dosya yükleme veya doğrudan metin yapıştırma (+ opsiyonel başlık; boşsa tarih + ilk birkaç kelime).
- **Hız profilleri:**
  - `beginner` (Başlangıç, ~100 WPM, 0.85x)
  - `intermediate` (Orta, ~120 WPM, 1.0x)
  - `conversational` (Gündelik, ~145 WPM, 1.1x)
  - `fast` (Hızlı konuşmacı, ~170 WPM, 1.25x)
- **Konuşmacı tonları:** Hazır profiller (`Avrupa Parlamentosu Konuşmacısı`, `Cumhurbaşkanı`, `Patron`, `Köylü`, `Üniversite Öğrencisi`) + serbest özel ton alanı.
- **TTS motorları:**
  - Ana motor: Gemini 3.8 Flash-Lite TTS (`gemini-3.8-flash-lite-tts`) / Gemini 3.8 Flash TTS (`gemini-3.8-flash-tts`) — Google AI Studio API anahtarı (Free Tier uyumlu, uzun metinlerde güvenli paragraf parçalama, `429` kota aşımında kullanıcı bildirimli Edge TTS'ye geçiş).
  - Anahtarsız yedek: Microsoft Edge TTS (Amerikan İngilizcesi ve Türkçe nöral sesler; özel karakter tonlarını desteklemediği arayüzde açıkça belirtilir).
- **Yerel önbellek:** Disk tabanlı, `SHA-256(text + lang + speed + tone + engine + voice)` anahtarlı; önbellek boyutu göstergesi ve kullanıcı kontrollü **Önbelleği Temizle** işlevi.
- **Pratik akışı:**
  1. İki aşamalı başlatma: önce **Sesi Hazırla** (API/önbellek), ardından **Pratiğe Başla** → `3-2-1` geri sayım.
  2. Mikrofon seçimi, canlı VU metre ve kulaklık/ses işleme filtreleri (`echoCancellation`, `autoGainControl`, `noiseSuppression` varsayılan kapalı).
  3. Gizli metin: önerilen varsayılan gizli, ama kullanıcı isterse pratik öncesi açık başlatabilir veya takıldığı anda tek tık/`T` ile açıp bakabilir; açıldığında aktif paragrafa otomatik hizalanır.
  4. Décalage için manuel bitiş: orijinal konuşma bitince kayıt otomatik kesilmez; sakin ve belirgin bir görsel banner ("Konuşma bitti — kaydı durdurmayı unutmayın") çıkar, kullanıcı durdurana kadar mikrofon devam eder.
- **Kayıt, miks ve arşiv:**
  - Non-destructive kayıt: ham `original.wav` (veya orijinal ses dosyası) + ham `clean.wav` + varsayılan `%30 / %80` `mix.wav` + `session.json` olarak `{kaynak}_deneme-01`, `deneme-02`... klasörlerine kaydedilir.
  - Kayıt sonrası ve arşivde: gerçek zamanlı önizleme, `Orijinal %` (varsayılan 30), `Çeviri %` (varsayılan 80), `Senkron ±500ms`, `Loudness Dengeleme`, `Stereo Ayrım` kontrolleri ve miksi yeniden dışa aktarma.

## Mimari
- **Frontend (TypeScript / React 19 / Tailwind v4):** Tasarım sistemi (OKLCH dark studio booth tokens), AudioWorklet PCM 16-bit kayıt, canlı VU metre, eşzamanlı oynatma/kayıt zamanlaması, RMS normalizasyon + soft limiter + OfflineAudioContext miks ve WAV dışa aktarma.
- **Backend (İnce Rust / Tauri v2):** `.txt`/`.docx` okuma, metin parçalama, Gemini TTS REST istemcisi (PCM→WAV), Edge TTS WebSocket istemcisi (`kothok-edge-tts`), kalıcı disk önbelleği + temizleme, oturum klasörü ve dosya yazma/okuma, ayar saklama.

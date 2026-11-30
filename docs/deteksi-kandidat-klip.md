# Deteksi kandidat klip

KlipKu membantu pengguna menemukan bagian yang layak dijadikan klip pendek dari video percakapan YouTube, seperti podcast, wawancara, dan video edukasi. Penilaian berfokus pada pembuka, konteks yang cukup untuk memahami klip, dan payoff yang tuntas dalam rentang yang sama. Untuk pilot, kualitas rekomendasi diukur lewat penilaian manusia dan waktu menemukan klip layak. Prediksi performa publikasi memerlukan data publikasi.

## Persiapan pilot lokal

Jalankan Ollama di perangkat, lalu pasang model awal dengan `ollama pull qwen2.5:3b`. Saat membuka KlipKu, pastikan layanan Ollama tersedia di `127.0.0.1:11434`. Pilih mode subtitle **Lokal** saat mengekspor klip pilot. Model 3B adalah titik awal yang akan dievaluasi pada perangkat target.

## Alur pengguna

1. Masukkan URL YouTube dan klik **Cari kandidat**. Tampilkan tahapan dan cakupan analisis selama proses berlangsung.
2. KlipKu memeriksa apakah Ollama dan model lokal siap. Jika belum siap, tampilkan langkah yang diperlukan agar pengguna bisa mencoba lagi. Pencarian, percobaan ulang, dan penilaian ulang berjalan di perangkat.
3. Tampilkan hingga tiga kandidat dalam urutan kualitas editorial. Setiap kandidat menampilkan waktu awal dan akhir, alasan singkat berdasarkan isi klip, serta satu saran edit yang konkret jika ada. Contoh saran, “Geser awal dari 08:12 ke 08:16 untuk langsung masuk ke pertanyaan.”
4. **Pakai rentang ini** mengisi kolom awal dan akhir yang sudah ada. Saat batas digeser, tandai penilaian lama sebagai **Berdasarkan batas sebelumnya**. **Nilai ulang** menilai rentang terbaru saat diminta. Pengguna bisa mengekspor tanpa menunggu penilaian ulang.

## Layer di editor

Geser layer yang dipilih langsung di pratinjau dan tarik pegangan untuk mengubah ukurannya. Setiap layer punya track yang bisa memilih layer, menggeser waktu tampil, atau memangkas kedua batas. Posisi dan waktu yang presisi tetap bisa diisi lewat kolom editor. Track memakai waktu relatif terhadap awal klip. Preset menyimpan urutan dan pengaturan layer, sedangkan perubahan di satu klip mengikuti klip itu saat ekspor batch.

## Sumber transkrip dan penilaian

- Utamakan subtitle YouTube bertimestamp. Jika subtitle tidak tersedia atau timestamp-nya terlalu kasar untuk memilih batas klip, transkripsikan audio dengan Whisper lokal. Pengambilan video atau subtitle YouTube tetap membutuhkan internet. Transkripsi dan penilaian untuk pilot berjalan di perangkat tanpa kredensial cloud.
- Gunakan model lokal yang dijalankan melalui Ollama. Minta respons terstruktur berisi ID baris awal dan akhir transkrip, alasan, dan saran edit jika ada. KlipKu memetakan ID tersebut ke timestamp video sumber dan memvalidasi rentangnya. Jika Ollama atau model gagal, tawarkan percobaan ulang atau pemotongan manual.
- Untuk video panjang, analisis bagian transkrip yang saling tumpang tindih dan pertahankan timestamp relatif terhadap video sumber. Gabungkan hasil sebelum memilih tiga kandidat terbaik. Pertahankan satu versi terbaik jika beberapa rentang menangkap momen yang sama. Rentang yang beririsan boleh sama-sama tampil jika masing-masing punya payoff berbeda.
- Targetkan 30–60 detik per kandidat. Izinkan rentang lebih pendek atau panjang saat itu diperlukan untuk menjaga konteks atau menyelesaikan payoff. Periksa bahwa batas awal dan akhir valid untuk video sumber sebelum rentang ditampilkan atau digunakan.
- Analisis berjalan sebelum pemilihan timestamp. Pemotongan dan ekspor tetap memakai alur yang sudah ada. Versi transkrip ini cocok untuk momen yang kekuatannya bisa dinilai dari percakapan.

## Hasil kosong, sebagian, dan gagal

| Kondisi | Perilaku |
| --- | --- |
| Analisis lengkap tanpa kandidat layak | Tampilkan **Tidak ada kandidat yang cukup kuat**. |
| Hanya sebagian video berhasil dianalisis | Tampilkan cakupan yang berhasil dan tandai rekomendasi sebagai hasil sebagian. Sediakan **Coba lagi**. |
| Analisis gagal | Tampilkan **Analisis gagal** dan sediakan **Coba lagi**. |
| Penilaian ulang gagal | Pertahankan batas yang sudah diedit dan beri tahu pengguna bahwa penilaian untuk batas terbaru belum tersedia. |

Pemotongan manual tersedia di semua kondisi.

## Pilot dan kriteria berhasil

Gunakan 20 video percakapan, termasuk beberapa yang menurut penilai manusia tidak punya momen kuat. Minta penilai memilih momen secara mandiri sebelum melihat rekomendasi AI. Pakai video dan rubrik editorial yang sama untuk pencarian manual dan pencarian dengan AI. Gunakan penilai berbeda atau seimbangkan urutan tugas agar ingatan atas pilihan sebelumnya tidak mendominasi pengukuran waktu.

Jalankan pilot dengan Ollama di perangkat target. Catat model, spesifikasi perangkat, dan waktu tunggu analisis agar hasil bisa diulang dan dibandingkan.

| Ukuran | Kriteria |
| --- | --- |
| Video dengan rekomendasi yang layak | Minimal satu kandidat layak di tiga teratas pada ≥80% video yang menurut penilai manusia punya momen kuat. |
| Waktu menemukan satu klip layak | Median waktu dengan AI ≤70% dari median waktu manual. Ukur dari mulai mencari sampai rentang layak dipilih, termasuk waktu tunggu analisis dan penyesuaian batas. Catat tugas yang gagal menemukan klip layak secara terpisah. |
| Rekomendasi pada video tanpa momen kuat | Laporkan jumlah dan proporsinya. |
| Penyesuaian batas | Laporkan median pergeseran absolut batas awal dan akhir dari kandidat terpilih ke rentang final, dalam detik. |

Tinjau momen kuat yang terlewat dan kasus saat AI memaksakan kandidat. Gunakan hasil pilot untuk memutuskan apakah fitur layak diuji lebih luas.

## Pembanding cloud setelah kredensial siap

Setelah pengguna menyiapkan kredensial, jalankan Groq sebagai pembanding dengan video, transkrip, dan rubrik yang sama. Sebelum mengirim teks bertimestamp ke Groq, minta izin sekali per video per sesi. Izin mencakup pencarian, percobaan ulang, dan penilaian ulang video yang sama. Bandingkan kualitas kandidat dan waktu menemukan klip layak dengan hasil Ollama.

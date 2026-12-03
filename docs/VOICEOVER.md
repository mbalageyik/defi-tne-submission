# Voice-over — Exchange of AI demo video (2:30)

Narration for the picture track that `pnpm demo:video` records (`.tne/video/exchange-of-ai-demo.mp4`,
see `docs/DEMO-SCRIPT.md`), in English and in Turkish. Every shot of the recording starts on the time
code below; the recorder writes the times it actually used to `.tne/video/exchange-of-ai-demo.chapters.txt`
(and the on-screen captions with their times to `exchange-of-ai-demo.srt`), so check that file first.

The video carries its own captions, so the voice does not need to repeat them: it tells the story, the
captions name what is on screen. Everything shown is a local test network with demo accounts, demo data
and test tokens; the narration says so where it matters (time travel, the simulated consent desk, the
test node).

Pace: about 140 words a minute in English and 115 in Turkish. Each line below fits its shot at that pace
with a breath to spare; leave the last second of a shot silent rather than rushing into the next one.

## English

| Time | Shot | Narration |
|---|---|---|
| 0:00–0:12 | Overview | AI compute is bought in advance, by contract, yet the same H100 hour is listed anywhere from $2.19 to $11.06. We are building its market: Exchange of AI, on Avalanche. |
| 0:12–0:32 | Provide | Anyone with a GPU or a Mac can sell. This demo homelab registered on chain, an attestor graded it after probes, and it posts collateral instead of hiring a sales team. Our node agent connects its model server, and the gateway keeps measuring its speed. |
| 0:32–0:55 | Buy | Now a buyer. Each series is one grade, region and data class over a delivery window, and a lot is ten thousand normalized tokens per minute for the hour. One transaction moves the buyer's test USDC into contract escrow and mints the capacity units: delivery versus payment. |
| 0:55–1:15 | Use | We move the devnet clock an hour forward and the window opens. The buyer signs an API key with its wallet, with no transaction and no fee, and calls an OpenAI-compatible endpoint. The gateway routes the request to the seller's node and meters every token. |
| 1:15–1:42 | Settle | One more hour and the window is over. An attestor committee signs what each seller delivered, and the contract settles. Sellers are paid for what they delivered; buyers are paid back the rest, plus an imbalance payment from the seller's collateral, and from the Delivery Assurance Fund when collateral runs out. Holders then redeem their share. |
| 1:42–2:01 | Desk | Companies with AI commitments they will not use can transfer a slice, but only with the provider's signed consent. The buyer's money waits in escrow and is refunded on any exit. On this devnet the consent desk is simulated. |
| 2:01–2:15 | Index | Every arm's-length trade is a print. The index publishes only with enough independent data, flags it when there is not, and any contract can read it as a Chainlink-compatible feed. |
| 2:15–2:30 | Network | Contracts on Avalanche C-Chain, a dedicated Avalanche L1 for the venue with allowlisted senders, and Interchain Messaging between them. Exchange of AI matches, Avalanche settles. We are building the price of compute. |

## Türkçe

| Süre | Sahne | Seslendirme |
|---|---|---|
| 0:00–0:12 | Genel bakış | Yapay zekâ işlem gücü önceden ve sözleşmeyle alınıyor; ama aynı H100 saati 2,19 ile 11,06 dolar arasında listeleniyor. Exchange of AI, bunun için Avalanche üzerinde geliştirdiğimiz piyasa. |
| 0:12–0:32 | Sağlayıcı | GPU'su ya da Mac'i olan herkes kapasite satabilir. Bu demo ev laboratuvarı zincir üzerinde kayıt oldu, testlerden sonra bir doğrulayıcı onu sınıflandırdı ve satış ekibi kurmak yerine teminat gösteriyor. Düğüm yazılımımız model sunucusunu ağ geçidine bağlıyor; ağ geçidi hızını sürekli ölçüyor. |
| 0:32–0:55 | Alım | Şimdi alıcı tarafı. Her seri, bir teslim penceresi boyunca tek bir sınıf, bölge ve veri sınıfıdır; bir lot, o saat boyunca dakikada on bin normalize token demek. Tek bir işlem, alıcının test USDC'sini sözleşme emanetine aktarır ve kapasite birimlerini oluşturur: ödeme karşılığı teslim. |
| 0:55–1:15 | Kullanım | Test ağının saatini bir saat ileri alıyoruz ve teslim penceresi açılıyor. Alıcı cüzdanıyla bir API anahtarı imzalar; işlem de ücret de yok. OpenAI uyumlu bir uç noktayı çağırır; ağ geçidi isteği satıcının düğümüne yönlendirir ve her token'ı ölçer. |
| 1:15–1:42 | Takas | Bir saat daha geçiyor ve pencere kapanıyor. Doğrulayıcı kurulu her satıcının ne teslim ettiğini imzalar, sözleşme de takası yapar. Satıcılar teslim ettikleri kadar ödeme alır; alıcılara kalan tutar geri ödenir, üstüne satıcının teminatından, teminat yetmezse Teslimat Güvence Fonu'ndan bir dengesizlik ödemesi yapılır. Ardından birim sahipleri paylarını tahsil eder. |
| 1:42–2:01 | Masa | Kullanmayacakları yapay zekâ taahhütleri olan şirketler bir dilimi devredebilir; ama yalnızca sağlayıcının imzalı onayıyla. Alıcının parası emanette bekler ve her çıkışta iade edilir. Bu test ağında onay masası simüle ediliyor. |
| 2:01–2:15 | Endeks | Taraflar arasındaki her bağımsız işlem bir veri noktasıdır. Endeks yalnızca yeterli bağımsız veri olduğunda yayımlanır, olmadığında bunu işaretler; her sözleşme onu Chainlink uyumlu bir veri akışı olarak okuyabilir. |
| 2:15–2:30 | Ağ | Sözleşmeler Avalanche C-Chain'de; pazar yeri için izinli göndericilerle çalışan ayrı bir Avalanche L1 ve aralarında Interchain Messaging var. Exchange of AI eşleştirir, Avalanche takas eder. İşlem gücünün fiyatını oluşturuyoruz. |

## Recording it

1. Record the picture: `pnpm demo:video` (about five minutes; see `scripts/README.md`). Open
   `.tne/video/exchange-of-ai-demo.chapters.txt` and check the shot starts against the tables above.
2. Record the voice in one take per language while the video plays muted on screen, starting each line
   when its shot starts (the chapter line in the captions changes then). A quiet room, a phone or USB
   microphone 15–20 cm away, no music. QuickTime (File → New Audio Recording), Voice Memos or Audacity
   all work; save as WAV or M4A, 48 kHz if the app asks. Cut silence before the first word so the voice
   starts at about 0.5 s, and keep the file at most 2:30 long.
3. Add the voice to the video. ffmpeg copies the picture as it is, cleans and levels the voice (high-pass
   at 80 Hz, loudness normalised to -16 LUFS for web video) and pads it with silence to the picture's end:

   ```sh
   ffmpeg -i .tne/video/exchange-of-ai-demo.mp4 -i voiceover-en.wav \
     -filter_complex "[1:a]highpass=f=80,loudnorm=I=-16:TP=-1.5:LRA=11,apad[voice]" \
     -map 0:v:0 -map "[voice]" -c:v copy -c:a aac -b:a 192k -ar 48000 -shortest \
     -movflags +faststart exchange-of-ai-demo-en.mp4
   ```

   For the Turkish take, the same command with `voiceover-tr.wav` and `exchange-of-ai-demo-tr.mp4`. If the
   voice runs early or late against the picture, shift it: `-itsoffset 0.3` placed before
   `-i voiceover-en.wav` delays it by 0.3 s (a negative value brings it forward).
4. Check the result is at most 2:30 and plays with sound:

   ```sh
   ffprobe -v error -show_entries format=duration -of csv=p=0 exchange-of-ai-demo-en.mp4
   ```

The `.srt` file next to the video holds the on-screen captions with their times, should a platform want
subtitles as a separate file; the narration itself is not subtitled there.

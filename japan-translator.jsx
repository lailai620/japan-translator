import { useState, useRef, useCallback, useEffect } from "react";

const LANGS = [
  { code: "zh-TW", label: "繁中", speechCode: "zh-TW", name: "繁體中文", flag: "🇹🇼" },
  { code: "zh-CN", label: "简中", speechCode: "zh-CN", name: "簡體中文", flag: "🇨🇳" },
  { code: "en",    label: "EN",   speechCode: "en-US", name: "English",  flag: "🇺🇸" },
  { code: "ja",    label: "日語", speechCode: "ja-JP", name: "日本語",   flag: "🇯🇵" },
];

async function callClaude(messages, system) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-4-20250514", max_tokens: 1000, system, messages }),
  });
  const data = await res.json();
  return data.content?.find(b => b.type === "text")?.text || "";
}

// ── Robust TTS ──────────────────────────────────────────────────────────────
// Waits for voices to be available, then speaks. Returns a cancel function.
function robustSpeak(text, speechCode, onDone) {
  if (!window.speechSynthesis) return () => {};
  window.speechSynthesis.cancel();

  const doSpeak = () => {
    const voices = window.speechSynthesis.getVoices();
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = speechCode;
    utt.rate = 0.88;

    // Pick best voice: exact match → prefix match → any
    const voice =
      voices.find(v => v.lang === speechCode) ||
      voices.find(v => v.lang.startsWith(speechCode.split("-")[0])) ||
      null;
    if (voice) utt.voice = voice;

    utt.onend   = () => onDone?.();
    utt.onerror = () => onDone?.();

    window.speechSynthesis.speak(utt);

    // Chrome bug: long utterances stall. Keep it alive with a resume ticker.
    const ticker = setInterval(() => {
      if (window.speechSynthesis.speaking) window.speechSynthesis.resume();
      else clearInterval(ticker);
    }, 5000);

    utt.onend = () => { clearInterval(ticker); onDone?.(); };
    utt.onerror = () => { clearInterval(ticker); onDone?.(); };
  };

  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    doSpeak();
  } else {
    // Voices not loaded yet (first call in Chrome) — wait for the event
    const handler = () => {
      window.speechSynthesis.removeEventListener("voiceschanged", handler);
      doSpeak();
    };
    window.speechSynthesis.addEventListener("voiceschanged", handler);
    // Fallback: try anyway after 500 ms even if event never fires
    setTimeout(() => {
      window.speechSynthesis.removeEventListener("voiceschanged", handler);
      doSpeak();
    }, 500);
  }

  return () => window.speechSynthesis.cancel();
}

// ── Component ───────────────────────────────────────────────────────────────
export default function Translator() {
  const [sourceLang, setSourceLang] = useState("zh-TW");
  const [targetLang, setTargetLang] = useState("ja");
  const [inputText,  setInputText]  = useState("");
  const [outputText, setOutputText] = useState("");
  const [furigana,   setFurigana]   = useState("");
  const [loading,    setLoading]    = useState(false);
  const [activeTab,  setActiveTab]  = useState("text");

  // voice input
  const [voiceInputLang, setVoiceInputLang] = useState("zh-TW");
  const [recording,   setRecording]   = useState(false);
  const [interimText, setInterimText] = useState("");

  // tts: which side is playing — "input" | "output" | "furi" | null
  const [speakingTarget, setSpeakingTarget] = useState(null);
  const cancelSpeakRef = useRef(null);

  // image
  const [imagePreview, setImagePreview] = useState(null);
  const [imageBase64,  setImageBase64]  = useState(null);

  const [copied, setCopied] = useState(false);
  const [toast,  setToast]  = useState(null);

  const recRef  = useRef(null);
  const fileRef = useRef(null);

  // Pre-load voices on mount so first click works instantly
  useEffect(() => {
    window.speechSynthesis?.getVoices();
  }, []);

  const showToast = (msg, type = "info") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const swapLangs = () => {
    setSourceLang(targetLang); setTargetLang(sourceLang);
    setInputText(outputText); setOutputText(""); setFurigana("");
  };

  // ── Translate ──────────────────────────────────────────────────────────────
  const translate = useCallback(async (text, imgB64, srcOverride, tgtOverride) => {
    const src = srcOverride || sourceLang;
    const tgt = tgtOverride || targetLang;
    if (!text && !imgB64) return;
    setLoading(true); setOutputText(""); setFurigana("");
    const srcName = LANGS.find(l => l.code === src)?.name || src;
    const tgtName = LANGS.find(l => l.code === tgt)?.name || tgt;
    const wantFuri = tgt === "ja";
    try {
      let messages;
      if (imgB64) {
        messages = [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: imgB64 } },
          { type: "text", text:
            `Extract all text from this image and translate to ${tgtName}. ` +
            (wantFuri ? `On the next line write "【讀音】" then hiragana readings for all kanji. ` : "") +
            `Return ONLY the translation${wantFuri ? " then 【讀音】 line" : ""}, nothing else.` }
        ]}];
      } else {
        messages = [{ role: "user", content:
          `Translate from ${srcName} to ${tgtName}: "${text}"` +
          (wantFuri ? `\nThen on the next line write "【讀音】" and the full hiragana reading.` : "") +
          `\nReturn ONLY the translation${wantFuri ? " then the 【讀音】 line" : ""}. No explanations.`
        }];
      }
      const result = await callClaude(messages,
        "You are an expert translator. Return only what is requested.");
      if (wantFuri && result.includes("【讀音】")) {
        const [main, ...rest] = result.split("【讀音】");
        setOutputText(main.trim()); setFurigana(rest.join("").trim());
      } else {
        setOutputText(result.trim());
      }
    } catch {
      showToast("翻譯失敗，請再試一次", "error");
    } finally {
      setLoading(false);
    }
  }, [sourceLang, targetLang]);

  // ── TTS helper ─────────────────────────────────────────────────────────────
  const speak = (text, langCode, side) => {
    if (!text) return;

    // If already playing this side → stop
    if (speakingTarget === side) {
      cancelSpeakRef.current?.();
      window.speechSynthesis?.cancel();
      setSpeakingTarget(null);
      return;
    }

    // Stop whatever is playing, then start new
    cancelSpeakRef.current?.();
    window.speechSynthesis?.cancel();

    const sc = LANGS.find(l => l.code === langCode)?.speechCode || langCode;
    setSpeakingTarget(side); // set IMMEDIATELY so button flips right away

    const cancel = robustSpeak(text, sc, () => {
      setSpeakingTarget(prev => prev === side ? null : prev);
    });
    cancelSpeakRef.current = cancel;
  };

  // ── Speech recognition ─────────────────────────────────────────────────────
  const startRecording = (langCode) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { showToast("此瀏覽器不支援語音辨識（建議用 Chrome）", "error"); return; }
    const rec = new SR();
    rec.lang = LANGS.find(l => l.code === langCode)?.speechCode || langCode;
    rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      setInterimText(interim);
      if (finalText) setInputText(finalText);
    };
    rec.onerror = (e) => {
      if (e.error !== "aborted") showToast("語音辨識失敗：" + e.error, "error");
      setRecording(false);
    };
    rec.onend = () => {
      setRecording(false); setInterimText("");
      if (finalText.trim()) translate(finalText.trim(), null, langCode, targetLang);
    };
    rec.start(); recRef.current = rec;
    setVoiceInputLang(langCode); setRecording(true);
    setInputText(""); setInterimText("");
  };
  const stopRecording = () => recRef.current?.stop();

  const copyText = (text) => {
    navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  };

  const srcInfo = LANGS.find(l => l.code === sourceLang);
  const tgtInfo = LANGS.find(l => l.code === targetLang);
  const voiceInfo = LANGS.find(l => l.code === voiceInputLang);

  return (
    <div style={{
      minHeight: "100vh", background: "#080810",
      fontFamily: "'Noto Serif JP', Georgia, serif",
      color: "#f0ece4", display: "flex", flexDirection: "column",
      alignItems: "center", padding: "24px 14px 40px", position: "relative", overflow: "hidden",
    }}>
      <div style={{ position:"fixed", inset:0, pointerEvents:"none",
        background:"radial-gradient(ellipse at 15% 15%,rgba(196,30,30,0.09) 0%,transparent 55%),radial-gradient(ellipse at 85% 85%,rgba(180,130,30,0.07) 0%,transparent 55%)" }} />
      <div style={{ position:"fixed", top:-80, right:-60, fontSize:260, color:"rgba(196,30,30,0.04)",
        fontWeight:900, fontFamily:"serif", pointerEvents:"none", userSelect:"none", lineHeight:1 }}>翻</div>
      <div style={{ position:"fixed", bottom:-50, left:-30, fontSize:160, color:"rgba(200,150,40,0.04)",
        fontWeight:900, fontFamily:"serif", pointerEvents:"none", userSelect:"none", lineHeight:1 }}>訳</div>

      {/* Header */}
      <div style={{ textAlign:"center", marginBottom:26 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:10, marginBottom:4 }}>
          <span style={{ fontSize:26 }}>⛩️</span>
          <h1 style={{ margin:0, fontSize:25, fontWeight:700,
            background:"linear-gradient(135deg,#f0ece4 30%,#c9a84c)",
            WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent", letterSpacing:"0.06em" }}>
            日本語翻譯
          </h1>
        </div>
        <p style={{ margin:0, fontSize:10, color:"#7a7068", letterSpacing:"0.22em" }}>JAPANESE TRAVEL TRANSLATOR</p>
        <div style={{ marginTop:6, opacity:0.5, fontSize:10, letterSpacing:"0.2em", color:"#c41e1e" }}>・ ⛩ ・ 🎋 ・ ⛩ ・</div>
      </div>

      <div style={{
        width:"100%", maxWidth:700,
        background:"rgba(16,14,22,0.97)",
        border:"1px solid rgba(196,30,30,0.22)", borderRadius:18,
        boxShadow:"0 28px 90px rgba(0,0,0,0.65),inset 0 1px 0 rgba(255,255,255,0.05)",
        overflow:"hidden",
      }}>
        {/* Tabs */}
        <div style={{ display:"flex", borderBottom:"1px solid rgba(196,30,30,0.14)", background:"rgba(8,6,14,0.7)" }}>
          {[{id:"text",icon:"✏️",label:"文字"},{id:"voice",icon:"🎙️",label:"語音"},{id:"image",icon:"📷",label:"圖片"}].map(t => (
            <button key={t.id} onClick={() => setActiveTab(t.id)} style={{
              flex:1, padding:"13px 6px", border:"none", cursor:"pointer",
              background:activeTab===t.id?"rgba(196,30,30,0.13)":"transparent",
              color:activeTab===t.id?"#f0ece4":"#5a5255",
              fontSize:13, fontFamily:"inherit", fontWeight:600, letterSpacing:"0.06em",
              borderBottom:activeTab===t.id?"2px solid #c41e1e":"2px solid transparent",
              transition:"all 0.2s", display:"flex", alignItems:"center", justifyContent:"center", gap:6,
            }}>{t.icon} {t.label}</button>
          ))}
        </div>

        {/* Lang bar */}
        <div style={{ display:"flex", alignItems:"center", padding:"13px 18px", gap:10,
          borderBottom:"1px solid rgba(196,30,30,0.1)" }}>
          <select value={sourceLang} onChange={e => { setSourceLang(e.target.value); setOutputText(""); setFurigana(""); }} style={selStyle}>
            {LANGS.filter(l => l.code !== targetLang).map(l =>
              <option key={l.code} value={l.code} style={{ background:"#1a1520" }}>{l.flag} {l.name}</option>)}
          </select>
          <button onClick={swapLangs} style={{
            flexShrink:0, width:36, height:36, borderRadius:"50%",
            background:"rgba(196,30,30,0.14)", border:"1px solid rgba(196,30,30,0.3)",
            color:"#c9a84c", fontSize:17, cursor:"pointer", transition:"all 0.2s",
            display:"flex", alignItems:"center", justifyContent:"center",
          }}
            onMouseEnter={e=>e.currentTarget.style.background="rgba(196,30,30,0.28)"}
            onMouseLeave={e=>e.currentTarget.style.background="rgba(196,30,30,0.14)"}
          >⇄</button>
          <select value={targetLang} onChange={e => { setTargetLang(e.target.value); setOutputText(""); setFurigana(""); }} style={selStyle}>
            {LANGS.filter(l => l.code !== sourceLang).map(l =>
              <option key={l.code} value={l.code} style={{ background:"#1a1520" }}>{l.flag} {l.name}</option>)}
          </select>
        </div>

        <div style={{ padding:18 }}>

          {/* ── TEXT TAB ── */}
          {activeTab === "text" && (
            <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
              <div style={{ position:"relative" }}>
                <textarea value={inputText} onChange={e => setInputText(e.target.value)}
                  onKeyDown={e => { if (e.key==="Enter"&&(e.metaKey||e.ctrlKey)) translate(inputText,null); }}
                  placeholder={`輸入 ${srcInfo?.name} 文字…`} rows={4}
                  style={{
                    width:"100%", padding:"12px 50px 12px 14px", boxSizing:"border-box",
                    background:"rgba(255,255,255,0.04)", border:"1px solid rgba(196,30,30,0.2)",
                    borderRadius:10, color:"#f0ece4", fontSize:16, fontFamily:"inherit",
                    resize:"vertical", outline:"none", transition:"border-color 0.2s", lineHeight:1.6,
                  }}
                  onFocus={e=>e.target.style.borderColor="rgba(196,30,30,0.5)"}
                  onBlur={e=>e.target.style.borderColor="rgba(196,30,30,0.2)"}
                />
                {inputText && (
                  <SpeakBtn
                    active={speakingTarget==="input"}
                    onClick={() => speak(inputText, sourceLang, "input")}
                    title={`朗讀 ${srcInfo?.name}`}
                    style={{ position:"absolute", top:10, right:10 }}
                  />
                )}
              </div>
              <ActionButton onClick={() => translate(inputText,null)} loading={loading} disabled={!inputText.trim()}>
                翻譯 Translate　（⌘/Ctrl + ↵）
              </ActionButton>
            </div>
          )}

          {/* ── VOICE TAB ── */}
          {activeTab === "voice" && (
            <div style={{ display:"flex", flexDirection:"column", gap:16 }}>
              <div style={{ background:"rgba(255,255,255,0.03)", borderRadius:12, padding:14,
                border:"1px solid rgba(196,30,30,0.14)" }}>
                <p style={{ margin:"0 0 10px", fontSize:11, color:"#7a7068", letterSpacing:"0.18em" }}>
                  🗣️ 選擇說話語言
                </p>
                <div style={{ display:"flex", gap:8 }}>
                  {LANGS.filter(l => ["zh-TW","zh-CN","ja"].includes(l.code)).map(l => (
                    <button key={l.code} onClick={() => !recording && setVoiceInputLang(l.code)} style={{
                      flex:1, padding:"11px 6px",
                      background:voiceInputLang===l.code?"rgba(196,30,30,0.24)":"rgba(255,255,255,0.05)",
                      border:voiceInputLang===l.code?"1px solid rgba(196,30,30,0.55)":"1px solid rgba(255,255,255,0.1)",
                      borderRadius:8, color:voiceInputLang===l.code?"#f0ece4":"#8a8070",
                      cursor:recording?"not-allowed":"pointer", fontFamily:"inherit",
                      fontSize:13, fontWeight:600, transition:"all 0.2s",
                    }}>{l.flag}<br/><span style={{ fontSize:11 }}>{l.label}</span></button>
                  ))}
                </div>
              </div>

              <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:12 }}>
                <button onClick={() => recording ? stopRecording() : startRecording(voiceInputLang)} style={{
                  width:100, height:100, borderRadius:"50%", border:"none", cursor:"pointer", fontSize:36,
                  background:recording?"linear-gradient(135deg,#c41e1e,#8b0000)":"rgba(196,30,30,0.14)",
                  outline:recording?"none":"2px solid rgba(196,30,30,0.4)",
                  color:"#f0ece4", transition:"all 0.3s",
                  boxShadow:recording?"0 0 32px rgba(196,30,30,0.7),0 0 70px rgba(196,30,30,0.25)":"none",
                  animation:recording?"rpulse 1.1s ease-in-out infinite":"none",
                  display:"flex", alignItems:"center", justifyContent:"center",
                }}>{recording?"⏹":"🎙️"}</button>
                <p style={{ margin:0, fontSize:13, letterSpacing:"0.14em",
                  color:recording?"#e84040":"#6a6060" }}>
                  {recording ? `● 錄音中 (${voiceInfo?.name})… 說完點停止` : `點擊，說${voiceInfo?.name}`}
                </p>
              </div>
              <style>{`@keyframes rpulse{0%,100%{transform:scale(1)}50%{transform:scale(1.07)}}`}</style>

              {(interimText || inputText) && (
                <div style={{ padding:"12px 14px", background:"rgba(255,255,255,0.04)", borderRadius:10,
                  border:"1px solid rgba(196,30,30,0.18)" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:5 }}>
                    <span style={{ fontSize:10, color:"#6a6060", letterSpacing:"0.12em" }}>辨識結果</span>
                    {inputText && (
                      <SpeakBtn active={speakingTarget==="input"}
                        onClick={() => speak(inputText, voiceInputLang, "input")}
                        title={`朗讀 ${voiceInfo?.name}`} />
                    )}
                  </div>
                  <span style={{ fontSize:16, color:"#d4d0c8" }}>
                    {inputText}
                    {interimText && <span style={{ color:"#7a7060" }}>{interimText}</span>}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* ── IMAGE TAB ── */}
          {activeTab === "image" && (
            <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
              <div onClick={() => fileRef.current?.click()} style={{
                border:"2px dashed rgba(196,30,30,0.28)", borderRadius:12, padding:22,
                textAlign:"center", cursor:"pointer", transition:"all 0.2s", background:"rgba(255,255,255,0.02)",
              }}
                onMouseEnter={e=>e.currentTarget.style.borderColor="rgba(196,30,30,0.55)"}
                onMouseLeave={e=>e.currentTarget.style.borderColor="rgba(196,30,30,0.28)"}
              >
                {imagePreview
                  ? <img src={imagePreview} alt="preview" style={{ maxWidth:"100%", maxHeight:200, borderRadius:8, objectFit:"contain" }} />
                  : <>
                      <div style={{ fontSize:36, marginBottom:8 }}>📸</div>
                      <p style={{ margin:0, color:"#8a8070", fontSize:14 }}>點擊上傳圖片</p>
                      <p style={{ margin:"4px 0 0", color:"#504848", fontSize:11 }}>支援 JPG、PNG、GIF</p>
                    </>}
              </div>
              <input ref={fileRef} type="file" accept="image/*" style={{ display:"none" }}
                onChange={e => {
                  const f = e.target.files[0]; if (!f) return;
                  const r = new FileReader();
                  r.onload = ev => { setImagePreview(ev.target.result); setImageBase64(ev.target.result.split(",")[1]); };
                  r.readAsDataURL(f);
                }} />
              {imagePreview && (
                <div style={{ display:"flex", gap:10 }}>
                  <ActionButton onClick={() => translate("", imageBase64)} loading={loading} style={{ flex:1 }}>
                    辨識並翻譯
                  </ActionButton>
                  <button onClick={() => { setImagePreview(null); setImageBase64(null); setOutputText(""); setFurigana(""); }}
                    style={{ padding:"0 16px", background:"rgba(255,255,255,0.05)",
                      border:"1px solid rgba(255,255,255,0.1)", borderRadius:10,
                      color:"#8a8070", cursor:"pointer", fontSize:13, fontFamily:"inherit" }}>清除</button>
                </div>
              )}
            </div>
          )}

          {/* ── OUTPUT (shared) ── */}
          {(loading || outputText) && (
            <div style={{ marginTop:18, borderRadius:12, overflow:"hidden",
              border:"1px solid rgba(196,30,30,0.22)", background:"rgba(196,30,30,0.05)" }}>
              <div style={{ padding:"10px 14px", borderBottom:"1px solid rgba(196,30,30,0.12)",
                display:"flex", alignItems:"center", justifyContent:"space-between",
                background:"rgba(196,30,30,0.07)" }}>
                <span style={{ fontSize:11, color:"#8a8070", letterSpacing:"0.16em" }}>
                  ▸ {tgtInfo?.flag} {tgtInfo?.name} 翻譯結果
                </span>
                {outputText && (
                  <div style={{ display:"flex", gap:6 }}>
                    <SpeakBtn active={speakingTarget==="output"}
                      onClick={() => speak(outputText, targetLang, "output")}
                      title={`朗讀 ${tgtInfo?.name}`} />
                    <IconBtn onClick={() => copyText(outputText)} title="複製">
                      {copied ? "✓" : "📋"}
                    </IconBtn>
                  </div>
                )}
              </div>

              <div style={{ padding:"14px 16px" }}>
                {loading ? (
                  <div style={{ display:"flex", gap:6, padding:"8px 0" }}>
                    {[0,1,2].map(i => <div key={i} style={{
                      width:8, height:8, borderRadius:"50%", background:"#c41e1e",
                      animation:`bonce 0.8s ${i*0.14}s infinite`,
                    }} />)}
                    <style>{`@keyframes bonce{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}`}</style>
                  </div>
                ) : (
                  <>
                    <p style={{ margin:0, fontSize:20, lineHeight:1.75, color:"#f0ece4",
                      letterSpacing:targetLang==="ja"?"0.06em":"0" }}>
                      {outputText}
                    </p>

                    {furigana && (
                      <div style={{ marginTop:12, paddingTop:12, borderTop:"1px solid rgba(196,30,30,0.12)" }}>
                        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:4 }}>
                          <span style={{ fontSize:11, color:"#c9a84c", letterSpacing:"0.16em" }}>読み方（讀音）</span>
                          <SpeakBtn active={speakingTarget==="furi"}
                            onClick={() => speak(furigana, targetLang, "furi")}
                            title="朗讀讀音" />
                        </div>
                        <p style={{ margin:0, fontSize:15, color:"#b0a898", lineHeight:1.85, letterSpacing:"0.06em" }}>
                          {furigana}
                        </p>
                      </div>
                    )}

                    {/* Speak both sides bar */}
                    <div style={{ marginTop:14, paddingTop:12, borderTop:"1px solid rgba(255,255,255,0.05)",
                      display:"flex", gap:8, flexWrap:"wrap" }}>
                      {inputText && (
                        <SpeakChip label={`▶ ${srcInfo?.flag} 原文`}
                          active={speakingTarget==="input"}
                          onClick={() => speak(inputText, sourceLang, "input")} />
                      )}
                      <SpeakChip label={`▶ ${tgtInfo?.flag} 翻譯`}
                        active={speakingTarget==="output"}
                        onClick={() => speak(outputText, targetLang, "output")} />
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Quick phrases */}
        <div style={{ borderTop:"1px solid rgba(196,30,30,0.1)", padding:"14px 18px" }}>
          <p style={{ margin:"0 0 9px", fontSize:11, color:"#5a5860", letterSpacing:"0.18em" }}>✦ 旅遊常用語</p>
          <div style={{ display:"flex", flexWrap:"wrap", gap:7 }}>
            {["謝謝","你好","多少錢？","廁所在哪裡？","請給我菜單","不好意思","我不懂日文","這是什麼？","好吃！","請再說一遍"].map(p => (
              <button key={p} onClick={() => { setInputText(p); setActiveTab("text"); translate(p,null); }} style={{
                padding:"5px 11px", background:"rgba(196,30,30,0.09)",
                border:"1px solid rgba(196,30,30,0.2)", borderRadius:20,
                color:"#c0b8b0", fontSize:12, cursor:"pointer", fontFamily:"inherit", transition:"all 0.18s",
              }}
                onMouseEnter={e=>{e.currentTarget.style.background="rgba(196,30,30,0.22)";e.currentTarget.style.color="#f0ece4";}}
                onMouseLeave={e=>{e.currentTarget.style.background="rgba(196,30,30,0.09)";e.currentTarget.style.color="#c0b8b0";}}
              >{p}</button>
            ))}
          </div>
        </div>
      </div>

      {toast && (
        <div style={{
          position:"fixed", bottom:22, left:"50%", transform:"translateX(-50%)",
          padding:"11px 20px", borderRadius:8, zIndex:999, maxWidth:"90vw", textAlign:"center",
          background:toast.type==="error"?"rgba(196,30,30,0.92)":"rgba(30,120,60,0.92)",
          color:"#fff", fontSize:14, boxShadow:"0 8px 30px rgba(0,0,0,0.45)",
        }}>{toast.msg}</div>
      )}

      <p style={{ marginTop:18, fontSize:10, color:"#302830", letterSpacing:"0.12em" }}>
        旅の友 · Travel Companion · ⌘/Ctrl+↵ to translate
      </p>
    </div>
  );
}

// ── Shared styles & sub-components ──────────────────────────────────────────

const selStyle = {
  flex:1, width:"100%", padding:"9px 10px",
  background:"rgba(255,255,255,0.06)", border:"1px solid rgba(196,30,30,0.22)",
  borderRadius:8, color:"#f0ece4", fontSize:13, fontFamily:"inherit",
  outline:"none", cursor:"pointer", appearance:"none", textAlign:"center",
};

// Dedicated speak/stop button — no onstart dependency
function SpeakBtn({ active, onClick, title, style = {} }) {
  return (
    <button onClick={onClick} title={title} style={{
      width:30, height:30, borderRadius:6, border:"none", cursor:"pointer",
      background: active ? "rgba(196,30,30,0.4)" : "rgba(255,255,255,0.09)",
      color: active ? "#ff6060" : "#c0b8b0",
      fontSize:15, display:"flex", alignItems:"center", justifyContent:"center",
      transition:"all 0.18s", flexShrink:0,
      outline: active ? "1px solid rgba(196,30,30,0.6)" : "1px solid rgba(255,255,255,0.12)",
      ...style,
    }}
      onMouseEnter={e => e.currentTarget.style.background = active ? "rgba(196,30,30,0.55)" : "rgba(255,255,255,0.18)"}
      onMouseLeave={e => e.currentTarget.style.background = active ? "rgba(196,30,30,0.4)" : "rgba(255,255,255,0.09)"}
    >{active ? "⏸" : "🔊"}</button>
  );
}

function IconBtn({ onClick, children, title }) {
  return (
    <button onClick={onClick} title={title} style={{
      background:"rgba(255,255,255,0.07)", border:"1px solid rgba(255,255,255,0.1)",
      borderRadius:6, padding:"0 8px", height:30, cursor:"pointer",
      fontSize:14, color:"#c0b8b0", transition:"all 0.18s",
      display:"flex", alignItems:"center", justifyContent:"center",
    }}
      onMouseEnter={e=>e.currentTarget.style.background="rgba(255,255,255,0.16)"}
      onMouseLeave={e=>e.currentTarget.style.background="rgba(255,255,255,0.07)"}
    >{children}</button>
  );
}

function ActionButton({ onClick, loading, disabled, children, style }) {
  return (
    <button onClick={onClick} disabled={disabled||loading} style={{
      width:"100%", padding:"12px",
      background:disabled||loading?"rgba(196,30,30,0.18)":"linear-gradient(135deg,#c41e1e 0%,#8b0000 100%)",
      border:"none", borderRadius:10, color:"#f0ece4",
      fontSize:14, fontFamily:"inherit", fontWeight:700,
      cursor:disabled||loading?"not-allowed":"pointer",
      letterSpacing:"0.1em", transition:"all 0.2s",
      boxShadow:disabled||loading?"none":"0 4px 18px rgba(196,30,30,0.35)",
      ...style,
    }}
      onMouseEnter={e=>{ if (!disabled&&!loading) e.currentTarget.style.transform="translateY(-1px)"; }}
      onMouseLeave={e=>{ e.currentTarget.style.transform="translateY(0)"; }}
    >{children}</button>
  );
}

function SpeakChip({ label, active, onClick }) {
  return (
    <button onClick={onClick} style={{
      padding:"7px 14px", borderRadius:20, cursor:"pointer",
      background:active?"rgba(196,30,30,0.22)":"rgba(255,255,255,0.05)",
      border:active?"1px solid rgba(196,30,30,0.45)":"1px solid rgba(255,255,255,0.1)",
      color:active?"#f06060":"#9a9290", fontSize:12, fontFamily:"inherit",
      transition:"all 0.18s", display:"flex", alignItems:"center", gap:5,
    }}
      onMouseEnter={e=>e.currentTarget.style.background=active?"rgba(196,30,30,0.3)":"rgba(255,255,255,0.1)"}
      onMouseLeave={e=>e.currentTarget.style.background=active?"rgba(196,30,30,0.22)":"rgba(255,255,255,0.05)"}
    >{label}</button>
  );
}

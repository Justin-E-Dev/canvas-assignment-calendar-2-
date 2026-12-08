// Video Transcriber: turns a video file, a YouTube link or a direct video link into a
// .txt transcript and downloads it when it's done.
//
// - YouTube: Gemini watches the video itself (POST /api/gemini { action: "transcribe", videoId, start, end }),
//   10 minutes at a time so every request finishes well inside Vercel's time limit.
// - Files and direct links: the browser decodes the soundtrack, turns it into 16 kHz mono WAV
//   pieces of about 75 s (small enough for Vercel's 4.5 MB request limit) and sends each one.
// Each request streams text back as {"t":…} lines and ends with "done", "more" (ask again with
// soFar to continue) or an error with retryAfter.
(function () {
  const $ = (id) => document.getElementById(id);
  const RATE = 16000;
  const PIECE_SEC = 75; // audio piece length
  const YT_PIECE_SEC = 600; // YouTube piece length

  let file = null;
  let stopped = false;
  let controller = null;
  let result = { name: "transcript", text: "" };

  // ---------- Picking a file ----------
  const drop = $("drop");
  function pickFile(f) {
    if (!f) return;
    file = f;
    setMode("file");
    drop.classList.add("has-file");
    $("dropTitle").textContent = f.name;
    $("dropBtn").textContent = "Choose a different file";
    $("dropHint").textContent = `${(f.size / 1048576).toFixed(1)} MB · ready to transcribe`;
  }
  $("fileInput").addEventListener("change", (e) => pickFile(e.target.files[0]));
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => pickFile(e.dataTransfer.files[0]));
  // Two tabs: "Upload a video" and "Paste a link". Whichever is showing is what gets transcribed.
  let mode = "file";
  function setMode(m) {
    mode = m;
    $("tabFile").classList.toggle("on", m === "file");
    $("tabLink").classList.toggle("on", m === "link");
    $("tabFile").setAttribute("aria-selected", m === "file");
    $("tabLink").setAttribute("aria-selected", m === "link");
    $("filePane").classList.toggle("hidden", m !== "file");
    $("linkPane").classList.toggle("hidden", m !== "link");
    if (m === "link") $("urlInput").focus();
  }
  $("tabFile").addEventListener("click", () => setMode("file"));
  $("tabLink").addEventListener("click", () => setMode("link"));

  // ---------- Progress ----------
  const setStatus = (s) => { $("status").textContent = s; };
  const setProgress = (done, total) => {
    const p = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
    $("bar").style.width = p + "%";
    $("pct").textContent = total ? p + "%" : "";
  };
  const setMsg = (s, error) => { $("msg").textContent = s || ""; $("msg").classList.toggle("error", !!error); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- Talking to Gemini ----------
  // Transcribes one piece, asking again with soFar until Gemini says it's done.
  async function transcribePiece(params, onText) {
    let soFar = "";
    let prefer = "";
    let avoid = [];
    let tries = 0;
    for (let round = 0; round < 12; round++) {
      if (stopped) throw new Error("stopped");
      controller = new AbortController();
      let end = null;
      let added = "";
      try {
        const r = await fetch("api/gemini", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "transcribe", ...params, soFar: soFar || undefined, prefer, avoid }),
          signal: controller.signal,
        });
        if (!r.ok) {
          let d = {};
          try { d = await r.json(); } catch { /* not JSON */ }
          if (r.status === 413) throw fatal("This piece was too big to send. Please report this.");
          if (d.setup) throw fatal(d.error);
          end = { error: d.error || `The server answered ${r.status}.`, retryAfter: d.retryAfter || 5 };
        } else {
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let buf = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl;
            while ((nl = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (!line) continue;
              let ev;
              try { ev = JSON.parse(line); } catch { continue; }
              if (ev.t) { added += ev.t; onText(soFar + added); }
              else end = ev;
            }
          }
        }
      } catch (e) {
        if (e.fatal || stopped) throw e;
        end = { error: "The connection dropped.", retryAfter: 3 };
      }
      soFar += added;
      if (end && end.model) prefer = end.model;
      if (end && end.done) return soFar;
      if (end && end.more) { tries = 0; continue; }
      // An error (or the stream ended without saying why).
      const err = (end && end.error) || "Gemini stopped without finishing.";
      if (end && (end.daily || end.setup)) throw fatal(err);
      if (end && end.avoid) avoid = end.avoid;
      if (++tries > 5) throw fatal(err + " Gave up after several tries.");
      const wait = (end && end.retryAfter) || 5;
      for (let s = wait; s > 0; s--) {
        if (stopped) throw new Error("stopped");
        setMsg(`${err} Trying again in ${s} s…`);
        await sleep(1000);
      }
      setMsg("");
      round--; // a retry doesn't count as a round
    }
    return soFar;
  }
  const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

  // ---------- YouTube ----------
  function youtubeId(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^(www|m|music)\./, "");
      if (host === "youtu.be") return u.pathname.slice(1, 12);
      if (host === "youtube.com" || host === "youtube-nocookie.com") {
        if (u.searchParams.get("v")) return u.searchParams.get("v").slice(0, 11);
        const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
        if (m) return m[1];
      }
    } catch { /* not a URL */ }
    return null;
  }

  // The video's length, from YouTube's own player (no key needed).
  function youtubeDuration(id) {
    return new Promise((resolve) => {
      const done = (v) => { clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => done(null), 15000);
      const make = () => {
        const holder = document.createElement("div");
        holder.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0;pointer-events:none";
        const el = document.createElement("div");
        holder.appendChild(el);
        document.body.appendChild(holder);
        const player = new YT.Player(el, {
          videoId: id, width: 1, height: 1, playerVars: { mute: 1 },
          events: {
            onReady: () => {
              let n = 0;
              const check = () => {
                const d = player.getDuration && player.getDuration();
                if (d > 0 || n++ > 20) { done(d > 0 ? d : null); setTimeout(() => holder.remove(), 0); }
                else setTimeout(check, 250);
              };
              check();
            },
            onError: () => done(null),
          },
        });
      };
      if (window.YT && YT.Player) return make();
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); make(); };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.onerror = () => done(null);
      document.head.appendChild(s);
    });
  }

  async function youtubeTitle(id) {
    try {
      const r = await fetch("api/youtube", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "info", videoId: id }) });
      const d = await r.json();
      if (!r.ok) throw fatal(d.error || "Couldn't find that video.");
      return d.title || null;
    } catch (e) {
      if (e.fatal) throw e;
      return null;
    }
  }

  async function runYouTube(id, opts, show) {
    setStatus("Looking up the video…");
    const [title, duration] = await Promise.all([youtubeTitle(id), youtubeDuration(id)]);
    result.name = title || `YouTube ${id}`;
    result.source = `https://www.youtube.com/watch?v=${id}`;
    result.duration = duration;
    const pieces = [];
    if (duration) for (let t = 0; t < duration; t += YT_PIECE_SEC) pieces.push([t, Math.min(duration, t + YT_PIECE_SEC)]);
    else pieces.push([null, null]); // length unknown: the whole video at once
    const texts = [];
    for (let i = 0; i < pieces.length; i++) {
      const [start, end] = pieces[i];
      setStatus(pieces.length > 1 ? `Gemini is transcribing part ${i + 1} of ${pieces.length}…` : "Gemini is watching and transcribing the video…");
      setProgress(i, pieces.length);
      const text = await transcribePiece({ videoId: id, start, end, ...opts }, (t) => show([...texts, t]));
      texts.push(text);
      show(texts);
    }
    setProgress(1, 1);
    return texts;
  }

  // ---------- Files and direct links ----------
  async function decodeAudio(buffer) {
    // Ask for 16 kHz straight away; browsers that can't do that decode at their own rate.
    const tries = [
      () => new OfflineAudioContext(1, 1, RATE),
      () => new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RATE }),
      () => new (window.AudioContext || window.webkitAudioContext)(),
    ];
    let lastErr;
    for (const make of tries) {
      let ctx;
      try {
        ctx = make();
        const audio = await ctx.decodeAudioData(buffer.slice(0));
        if (ctx.close) ctx.close().catch(() => {});
        return audio;
      } catch (e) {
        lastErr = e;
        if (ctx && ctx.close) ctx.close().catch(() => {});
      }
    }
    throw lastErr;
  }

  // Mixes to mono and resamples to 16 kHz.
  function toMono16k(audio) {
    const n = audio.length;
    const mono = new Float32Array(n);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const d = audio.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += d[i] / audio.numberOfChannels;
    }
    if (audio.sampleRate === RATE) return mono;
    const ratio = audio.sampleRate / RATE;
    const out = new Float32Array(Math.floor(n / ratio));
    for (let i = 0; i < out.length; i++) {
      const a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b; j++) sum += mono[j];
      out[i] = b > a ? sum / (b - a) : mono[a] || 0;
    }
    return out;
  }

  // Splits at the quietest moment near each cut, so words are rarely cut in half.
  function splitPoints(samples) {
    const cuts = [0];
    const win = RATE / 10; // 100 ms
    let pos = 0;
    while (samples.length - pos > (PIECE_SEC + 15) * RATE) {
      const target = pos + PIECE_SEC * RATE;
      let best = target, bestE = Infinity;
      for (let s = target - 8 * RATE; s < target + 4 * RATE; s += win) {
        let e = 0;
        for (let j = s; j < s + win; j++) e += samples[j] * samples[j];
        if (e < bestE) { bestE = e; best = s + win / 2; }
      }
      pos = Math.floor(best);
      cuts.push(pos);
    }
    cuts.push(samples.length);
    return cuts;
  }

  function wavBase64(samples) {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
    str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, "data"); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function runAudio(blob, name, opts, show) {
    result.name = name.replace(/\.[^.]+$/, "") || "transcript";
    setStatus("Reading the sound from the video…");
    let audio;
    try {
      audio = await decodeAudio(await blob.arrayBuffer());
    } catch {
      throw fatal("Your browser couldn't read the sound in this file. MP4, MOV, WebM, MP3 and M4A usually work; for other formats, convert to MP4 first. Very large files (over about 1–2 GB) may also be too big for the browser.");
    }
    const samples = toMono16k(audio);
    audio = null;
    result.duration = samples.length / RATE;
    if (result.duration < 0.5) throw fatal("This file has no sound to transcribe.");
    const cuts = splitPoints(samples);
    const texts = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      setStatus(cuts.length > 2 ? `Transcribing part ${i + 1} of ${cuts.length - 1}…` : "Transcribing…");
      setProgress(i, cuts.length - 1);
      const data = wavBase64(samples.subarray(cuts[i], cuts[i + 1]));
      const text = await transcribePiece(
        { audio: { mimeType: "audio/wav", data }, start: cuts[i] / RATE, end: cuts[i + 1] / RATE, ...opts },
        (t) => show([...texts, t]),
      );
      texts.push(text);
      show(texts);
    }
    setProgress(1, 1);
    return texts;
  }

  async function fetchVideo(url) {
    setStatus("Downloading the video…");
    let r;
    try {
      r = await fetch(url);
    } catch {
      throw fatal("That website doesn't let other sites download its videos. Download the video to your device and choose the file above instead.");
    }
    if (!r.ok) throw fatal(`Couldn't download that link (the site answered ${r.status}).`);
    const type = r.headers.get("content-type") || "";
    if (/text\/html/i.test(type)) throw fatal("That link is a web page, not a video file. Use a YouTube link or a direct link to a video file, or download the video and choose the file above.");
    const total = Number(r.headers.get("content-length")) || 0;
    const reader = r.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      if (stopped) throw new Error("stopped");
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      setStatus(`Downloading the video… ${(got / 1048576).toFixed(1)} MB`);
      if (total) setProgress(got, total);
    }
    return new Blob(parts, { type });
  }

  // ---------- Putting it together ----------
  const clock = (sec) => {
    sec = Math.round(sec);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const clean = (t) => t.replace(/^\s*```\w*\s*|\s*```\s*$/g, "").replace(/^\s*\[no speech\]\s*$/i, "").trim();
  const body = (texts) => texts.map(clean).filter(Boolean).join("\n\n");

  function fileText(partial) {
    const lines = [result.name];
    if (result.source) lines.push(`Source: ${result.source}`);
    if (result.duration) lines.push(`Length: ${clock(result.duration)}`);
    lines.push(`Transcribed: ${new Date().toLocaleString()}`);
    if (partial) lines.push("(Unfinished: transcription stopped partway.)");
    return lines.join("\n") + "\n\n" + (result.text || "[no speech found]") + "\n";
  }

  function download(partial) {
    const safe = result.name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || "transcript";
    const blob = new Blob([fileText(partial)], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${safe} - transcript.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  let partial = false;
  $("downloadBtn").addEventListener("click", () => download(partial));
  $("copyBtn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(fileText(partial));
      $("copyBtn").textContent = "Copied!";
      setTimeout(() => { $("copyBtn").textContent = "Copy text"; }, 1500);
    } catch {
      setMsg("Couldn't copy; use Download instead.", true);
    }
  });
  $("stopBtn").addEventListener("click", () => {
    stopped = true;
    if (controller) controller.abort();
  });

  $("startBtn").addEventListener("click", async () => {
    const url = mode === "link" ? $("urlInput").value.trim() : "";
    const useFile = mode === "file" ? file : null;
    if (!useFile && !url) {
      $("progressBox").classList.remove("hidden");
      setStatus("Nothing to transcribe yet");
      setMsg(mode === "file" ? "Choose a video file first." : "Paste a link first.", true);
      return;
    }
    const opts = { timestamps: $("optTimes").checked, speakers: $("optSpeakers").checked };
    stopped = false;
    partial = false;
    result = { name: "transcript", text: "" };
    $("progressBox").classList.remove("hidden");
    $("preview").textContent = "";
    $("downloadBtn").classList.add("hidden");
    $("copyBtn").classList.add("hidden");
    $("startBtn").disabled = true;
    $("stopBtn").classList.remove("hidden");
    setMsg("");
    setProgress(0, 0);
    const preview = $("preview");
    const show = (texts) => {
      result.text = body(texts);
      const atEnd = preview.scrollHeight - preview.scrollTop - preview.clientHeight < 40;
      preview.textContent = result.text;
      if (atEnd) preview.scrollTop = preview.scrollHeight;
    };
    try {
      const id = !useFile && youtubeId(url);
      if (id) await runYouTube(id, opts, show);
      else if (useFile) await runAudio(useFile, useFile.name, opts, show);
      else {
        let u;
        try { u = new URL(url); } catch { throw fatal("That doesn't look like a link."); }
        result.source = url;
        const blob = await fetchVideo(u.href);
        const name = decodeURIComponent(u.pathname.split("/").pop() || "") || u.hostname;
        await runAudio(blob, name, opts, show);
        result.source = url;
      }
      setStatus("Done! Your transcript has been downloaded.");
      download(false);
      $("downloadBtn").textContent = "Download again";
    } catch (e) {
      partial = true;
      setStatus(stopped ? "Stopped" : "Couldn't finish");
      setMsg(stopped ? "" : e.message || "Something went wrong.", !stopped);
      $("downloadBtn").textContent = "Download what's done";
    } finally {
      $("startBtn").disabled = false;
      $("stopBtn").classList.add("hidden");
      const any = !!result.text;
      $("downloadBtn").classList.toggle("hidden", !any);
      $("copyBtn").classList.toggle("hidden", !any);
    }
  });
})();

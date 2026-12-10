// Teleprompter: write a script, have Gemini change it, then read it from a full-screen
// prompter that follows your voice (Web Speech API), highlights the sentence you're on and
// shows an estimated time left that you can hide or show.
//
// Everything is saved in this browser (localStorage). AI changes go through
// POST /api/gemini { action: "rewrite", script, instruction, selection? }, which streams
// text back as {"t":…} lines like the other Gemini features.
(function () {
  // The prompter can move into a small window of its own, so look inside it too.
  const prompterEl = document.getElementById("prompter");
  const $ = (id) => document.getElementById(id) || prompterEl.querySelector("#" + id);
  const KEY = "teleprompter.v1";
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const st = {
    script: saved.script || "",
    wpm: saved.wpm || 140,
    size: saved.size || 48,
    mode: saved.mode || "voice",
    mirror: !!saved.mirror,
    showTimer: saved.showTimer !== false,
    miniSize: saved.miniSize || 22,
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* storage full or off */ } };

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const fmt = (sec) => {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  };
  const countWords = (t) => (t.match(/\S+/g) || []).length;

  // ---------- Editor ----------
  const ta = $("script");
  ta.value = st.script;
  function updateStats() {
    const n = countWords(ta.value);
    $("stats").textContent = n ? `${n} words · about ${fmt((n / st.wpm) * 60)} at ${st.wpm} words a minute` : "";
  }
  let saveTimer;
  ta.addEventListener("input", () => {
    st.script = ta.value;
    updateStats();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
  });

  // Settings
  $("mode").value = st.mode;
  $("wpm").value = st.wpm;
  $("size").value = st.size;
  $("mirror").checked = st.mirror;
  const showSettings = () => {
    $("wpmVal").textContent = `(${st.wpm} words/min)`;
    $("sizeVal").textContent = `(${st.size}px)`;
  };
  showSettings();
  updateStats();
  $("mode").addEventListener("change", (e) => { st.mode = e.target.value; save(); });
  $("wpm").addEventListener("input", (e) => { st.wpm = Number(e.target.value); showSettings(); updateStats(); save(); });
  $("size").addEventListener("input", (e) => { st.size = Number(e.target.value); showSettings(); save(); });
  $("mirror").addEventListener("change", (e) => { st.mirror = e.target.checked; save(); });
  if (!SR) {
    $("mode").querySelector('[value="voice"]').textContent = "Follow my voice (needs Chrome, Edge or Safari)";
  }

  // ---------- Asking Gemini ----------
  let undoText = null;
  let aiBusy = false;
  $("undoBtn").addEventListener("click", () => {
    if (undoText == null) return;
    const now = ta.value;
    ta.value = undoText;
    undoText = now;
    $("undoBtn").textContent = $("undoBtn").textContent.startsWith("Undo") ? "Redo AI change" : "Undo AI change";
    ta.dispatchEvent(new Event("input"));
  });
  $("chips").addEventListener("click", (e) => {
    if (e.target.classList.contains("tp-chip")) ask(e.target.textContent);
  });
  $("aiBtn").addEventListener("click", () => ask($("aiInput").value.trim()));
  $("aiInput").addEventListener("keydown", (e) => { if (e.key === "Enter") ask($("aiInput").value.trim()); });

  const aiMsg = (s, err) => { $("aiMsg").textContent = s || ""; $("aiMsg").classList.toggle("error", !!err); };

  async function ask(instruction) {
    if (aiBusy) return;
    if (!instruction) { aiMsg("Type what you'd like changed, or pick one of the buttons.", true); return; }
    const before = ta.value;
    const a = ta.selectionStart, b = ta.selectionEnd;
    const selection = b > a ? before.slice(a, b) : "";
    if (!before.trim() && !/write|draft|create|make/i.test(instruction)) {
      aiMsg("Your script is empty. Type or paste it first, or ask AI to write one (e.g. \"write a 2 minute speech about…\").", true);
      return;
    }
    aiBusy = true;
    ta.disabled = true;
    $("aiBtn").disabled = true;
    aiMsg(selection ? "Rewriting the selected part…" : "Rewriting your script…");
    const show = (text) => {
      ta.value = selection ? before.slice(0, a) + text + before.slice(b) : text;
    };
    try {
      const text = await stream({ action: "rewrite", script: before, instruction, selection: selection || undefined }, show);
      const clean = text.replace(/^\s*```\w*\s*|\s*```\s*$/g, "").replace(/^\s*<<<\s*|\s*>>>\s*$/g, "").trim();
      if (!clean) throw new Error("Gemini didn't send anything back. Try again.");
      show(selection ? clean : clean + "\n");
      undoText = before;
      $("undoBtn").disabled = false;
      $("undoBtn").textContent = "Undo AI change";
      $("aiInput").value = "";
      aiMsg("Done. Not what you wanted? Press Undo AI change.");
    } catch (e) {
      ta.value = before;
      aiMsg(e.message || "Something went wrong.", true);
    } finally {
      aiBusy = false;
      ta.disabled = false;
      $("aiBtn").disabled = false;
      st.script = ta.value;
      save();
      updateStats();
    }
  }

  // Streams one Gemini answer, asking again with soFar until it's finished.
  async function stream(params, onText) {
    let soFar = "", prefer = "", avoid = [], tries = 0;
    for (let round = 0; round < 8; round++) {
      let end = null, added = "";
      try {
        const r = await fetch("api/gemini", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...params, soFar: soFar || undefined, prefer, avoid }),
        });
        if (!r.ok) {
          let d = {};
          try { d = await r.json(); } catch { /* not JSON */ }
          if (d.setup) throw Object.assign(new Error(d.error), { fatal: true });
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
              if (ev.t) { added += ev.t; onText(soFar + added); } else end = ev;
            }
          }
        }
      } catch (e) {
        if (e.fatal) throw e;
        end = { error: "The connection dropped.", retryAfter: 3 };
      }
      soFar += added;
      if (end && end.model) prefer = end.model;
      if (end && end.done) return soFar;
      if (end && end.more) { tries = 0; continue; }
      const err = (end && end.error) || "Gemini stopped without finishing.";
      if ((end && end.daily) || ++tries > 3) throw new Error(err);
      if (end && end.avoid) avoid = end.avoid;
      const wait = (end && end.retryAfter) || 5;
      aiMsg(`${err} Trying again in ${wait} s…`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      round--;
    }
    return soFar;
  }

  // ---------- The prompter ----------
  const P = $("prompter"), scroller = $("scroller"), textEl = $("text");
  let words = []; // { el, norm, line }
  let lines = []; // span elements, one per sentence
  let pos = 0; // index of the next word to say (fractional in steady-speed mode)
  let running = false;
  let elapsed = 0, lastTick = 0, startPos = 0;
  let curLine = -1;
  // The small window (picture-in-picture or popup) the prompter has moved into, if any.
  let mini = null;
  const markAt = () => (mini ? 0.14 : 0.36); // how far down the reading line sits

  const norm = (w) => w.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, "");

  function build() {
    textEl.innerHTML = "";
    words = [];
    lines = [];
    const paras = st.script.replace(/\r/g, "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    for (const para of paras) {
      const p = document.createElement("p");
      p.className = "tp-para";
      // One "line" per sentence, and per line break inside a paragraph.
      const pieces = para.split(/\n/).flatMap((l) => l.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || [l]);
      for (const piece of pieces) {
        if (!piece.trim()) continue;
        const line = document.createElement("span");
        line.className = "tp-line";
        line.dataset.line = lines.length;
        for (const raw of piece.trim().split(/\s+/)) {
          const w = document.createElement("span");
          w.className = "w";
          w.textContent = raw;
          w.dataset.i = words.length;
          line.append(w, " ");
          words.push({ el: w, norm: norm(raw), line: lines.length });
        }
        p.append(line, " ");
        lines.push(line);
      }
      textEl.appendChild(p);
    }
  }

  function applyLook() {
    textEl.style.fontSize = (mini ? st.miniSize : st.size) + "px";
    P.classList.toggle("mini", !!mini);
    $("popBtn").textContent = mini ? "⤢ Full screen" : "⧉ Small window";
    $("popBtn").title = mini ? "Back to the big prompter" : "Small window you can drag under your webcam";
    P.classList.toggle("mirror", st.mirror);
    P.classList.toggle("auto", st.mode === "auto");
    $("timer").classList.toggle("hidden", !st.showTimer);
    $("timerBtn").textContent = st.showTimer ? "Hide timer" : "Show timer";
    $("speedLabel").textContent = `${st.wpm} wpm`;
  }

  // Marks words already said, highlights the current sentence, and scrolls it to the marker.
  let saidUpTo = 0;
  function render() {
    const p = Math.min(words.length, Math.floor(pos));
    if (p > saidUpTo) for (let i = saidUpTo; i < p; i++) words[i].el.classList.add("said");
    else for (let i = p; i < saidUpTo; i++) words[i].el.classList.remove("said");
    saidUpTo = p;
    const li = words.length ? words[Math.min(p, words.length - 1)].line : -1;
    if (li !== curLine) {
      lines.forEach((l, i) => {
        l.classList.toggle("cur", i === li);
        l.classList.toggle("done", i < li);
      });
      curLine = li;
    }
  }

  // Smoothly keeps the current word's line at the marker (36% down the screen).
  let scrollTarget = 0;
  function targetScroll() {
    if (!words.length) return 0;
    const i = Math.min(words.length - 1, Math.floor(pos));
    let y = words[i].el.offsetTop;
    if (st.mode === "auto" && i + 1 < words.length) {
      // Glide between words so steady speed doesn't jump line to line.
      const next = words[i + 1].el.offsetTop;
      y += (next - y) * (pos - i);
    }
    return Math.max(0, y - scroller.clientHeight * markAt() + 6);
  }

  // Runs frames in whichever window shows the prompter (the small window has its own clock,
  // and a hidden main tab would slow down), restarting the loop when it moves.
  let loopId = 0;
  function kick() {
    const id = ++loopId;
    const win = (mini && mini.win) || window;
    lastTick = 0;
    const step = (t) => {
      if (id !== loopId || P.classList.contains("hidden")) return;
      frame(t);
      win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  }

  function frame(t) {
    const dt = lastTick ? Math.max(0, Math.min(0.25, (t - lastTick) / 1000)) : 0;
    lastTick = t;
    if (running) {
      elapsed += dt;
      if (st.mode === "auto") {
        pos = Math.min(words.length, pos + (st.wpm / 60) * dt);
        if (pos >= words.length) stop("The end");
      }
    }
    render();
    scrollTarget = targetScroll();
    const cur = scroller.scrollTop;
    const diff = scrollTarget - cur;
    if (Math.abs(diff) > 0.5 && !userScrolling) scroller.scrollTop = cur + diff * Math.min(1, dt * (st.mode === "auto" ? 12 : 6));
    updateTimer();
  }

  // ---------- Time left ----------
  let rate = null; // learned words per minute
  function updateTimer() {
    const left = words.length - Math.floor(pos);
    const said = Math.floor(pos) - startPos;
    if (st.mode === "voice" && running && elapsed > 12 && said > 15) {
      const now = Math.max(70, Math.min(240, (said / elapsed) * 60));
      rate = rate ? rate * 0.97 + now * 0.03 : now;
    }
    const wpm = st.mode === "voice" && rate ? rate : st.wpm;
    $("left").textContent = left > 0 ? `~${fmt((left / wpm) * 60)} left` : "Finished";
    $("elapsed").textContent = `${fmt(elapsed)} elapsed${st.mode === "voice" && rate ? ` · your pace ${Math.round(rate)} wpm` : ""}`;
  }

  // ---------- Following your voice ----------
  let rec = null, listening = false, heard = [];

  const same = (a, b) => {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length < 4 || b.length < 4) return false;
    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    return k >= 4 && k >= Math.min(a.length, b.length) - 2;
  };

  // Finds where the last few heard words are in the script, a little behind to well ahead of
  // where we are, and moves there. Never goes backwards on its own.
  function follow(spoken) {
    const tail = spoken.slice(-7);
    if (!tail.length) return;
    const from = Math.max(0, Math.floor(pos) - 3), to = Math.min(words.length - 1, Math.floor(pos) + 45);
    let best = -1, bestScore = 0;
    for (let j = from; j <= to; j++) {
      if (!same(tail[tail.length - 1], words[j].norm)) continue;
      // Count how many of the heard words line up, in order, just before j (allowing skips).
      let k = j - 1, score = 1;
      for (let h = tail.length - 2; h >= 0 && k >= 0 && k > j - 12; h--) {
        for (let back = 0; back < 3 && k - back >= 0; back++) {
          if (same(tail[h], words[k - back].norm)) { score++; k -= back + 1; break; }
        }
      }
      const ahead = j - pos;
      const ok = score >= 3 || (score >= 2 && ahead < 20) || (score === 1 && ahead < 4 && words[j].norm.length >= 4);
      const value = score - Math.max(0, ahead) * 0.04;
      if (ok && value > bestScore) { bestScore = value; best = j; }
    }
    if (best >= 0 && best + 1 > pos) pos = best + 1;
    if (pos >= words.length) setStatus("You reached the end!", "live");
  }

  function startVoice() {
    if (!SR) {
      setStatus("Your browser can't listen. Switched to steady speed.", "err");
      st.mode = "auto"; save(); $("mode").value = "auto"; applyLook();
      return startAuto();
    }
    // Listen from the window the prompter is in: Chrome can stop listening for a page you're
    // not looking at, and the small window is the one you're using.
    const win = P.ownerDocument.defaultView || window;
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition || SR;
    const r = rec = new Rec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    heard = [];
    rec.onresult = (e) => {
      // The newest few results, finished and in-progress, as plain words.
      const parts = [];
      for (let i = Math.max(0, e.results.length - 3); i < e.results.length; i++) parts.push(e.results[i][0].transcript);
      const spoken = parts.join(" ").split(/\s+/).map(norm).filter(Boolean);
      follow(spoken);
      setStatus("● Listening", "live");
    };
    rec.onerror = (e) => {
      if (rec !== r) return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setStatus("Microphone blocked. Allow it in the address bar, then press Start.", "err");
        stop();
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        setStatus(`Listening problem (${e.error}). Retrying…`, "err");
      }
    };
    rec.onend = () => {
      // Browsers stop listening after a pause; start again while we're running.
      if (listening && rec === r) setTimeout(() => { if (listening && rec === r) try { r.start(); } catch { /* already started */ } }, 150);
    };
    listening = true;
    try { rec.start(); } catch { /* already started */ }
    setStatus("● Listening, start speaking", "live");
  }

  // After the prompter moves between windows, listen again from the new one.
  function relisten() {
    if (!running || st.mode !== "voice" || !rec) return;
    const old = rec;
    rec = null;
    try { old.abort(); } catch { /* not running */ }
    startVoice();
  }

  function startAuto() {
    setStatus("Scrolling", "live");
  }

  function start() {
    if (!words.length) return;
    if (pos >= words.length) restart();
    running = true;
    startPos = Math.floor(pos);
    $("playBtn").textContent = "❚❚ Pause";
    if (st.mode === "voice") startVoice(); else startAuto();
    idleSoon();
  }

  function stop(msg) {
    running = false;
    listening = false;
    if (rec) { try { rec.abort(); } catch { /* not running */ } rec = null; }
    $("playBtn").textContent = "▶ Start";
    if (typeof msg === "string") setStatus(msg); else if (!$("status").classList.contains("err")) setStatus("Paused");
    P.classList.remove("idle");
  }

  function restart() {
    pos = 0; elapsed = 0; rate = null; startPos = 0;
    render();
    if (running && st.mode === "voice") { heard = []; }
  }

  function setStatus(s, kind) {
    const el = $("status");
    el.textContent = s || "";
    el.classList.toggle("live", kind === "live");
    el.classList.toggle("err", kind === "err");
  }

  // Controls fade while you're reading; move the mouse to bring them back.
  let idleTimer;
  function idleSoon() {
    P.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (running) P.classList.add("idle"); }, 3000);
  }
  P.addEventListener("mousemove", idleSoon);

  // Scrolling by hand (wheel/touch) moves the reading spot to what's at the marker.
  let userScrolling = false, userTimer;
  function userScrolled() {
    userScrolling = true;
    clearTimeout(userTimer);
    userTimer = setTimeout(() => {
      userScrolling = false;
      const y = scroller.scrollTop + scroller.clientHeight * markAt();
      let i = words.findIndex((w) => w.el.offsetTop + w.el.offsetHeight > y);
      if (i < 0) i = words.length - 1;
      pos = Math.max(0, i);
    }, 400);
  }
  scroller.addEventListener("wheel", userScrolled, { passive: true });
  scroller.addEventListener("touchmove", userScrolled, { passive: true });

  // Click any word to continue from there.
  textEl.addEventListener("click", (e) => {
    const w = e.target.closest(".w");
    if (w) { pos = Number(w.dataset.i); idleSoon(); }
  });

  function openPrompter(small) {
    st.script = ta.value;
    save();
    if (!st.script.trim()) { ta.focus(); ta.placeholder = "Type or paste your speech here first, then press Start prompter."; return; }
    build();
    pos = 0; elapsed = 0; rate = null; saidUpTo = 0; curLine = -1; lastTick = 0;
    P.classList.remove("hidden");
    setStatus(st.mode === "voice" ? (SR ? "Press Start, then speak" : "Press Start") : "Press Start");
    if (small === true) { applyLook(); popOut(); return; }
    applyLook();
    document.body.style.overflow = "hidden";
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
    scroller.scrollTop = 0;
    kick();
  }

  function closePrompter() {
    stop();
    if (mini) { const w = mini.win; mini.closing = true; popIn(); try { w.close(); } catch { /* already closed */ } }
    P.classList.add("hidden");
    document.body.style.overflow = "";
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  }

  // ---------- Small window by the camera ----------
  // Chrome and Edge can open an always-on-top window (Document Picture-in-Picture) that you can
  // drag anywhere, e.g. right under the webcam. Other browsers get a small ordinary popup.
  async function popOut() {
    if (mini) return;
    const W = 420, H = 240;
    let win = null, onTop = false;
    // Leave full screen first, or the small window can open inside the full-screen space.
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    try {
      if (window.documentPictureInPicture) {
        win = await window.documentPictureInPicture.requestWindow({ width: W, height: H });
        onTop = true;
      }
    } catch { win = null; }
    if (!win) {
      const left = Math.max(0, Math.round((screen.availWidth - W) / 2));
      win = window.open("", "teleprompter-mini", `popup,width=${W},height=${H},left=${left},top=0`);
    }
    if (!win) {
      setStatus("Your browser blocked the small window. Allow popups for this site.", "err");
      document.body.style.overflow = "hidden";
      kick();
      return;
    }
    const d = win.document;
    d.title = "Teleprompter";
    // Bring the page's styles along.
    for (const el of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const c = el.cloneNode(true);
      if (el.href) c.href = el.href; // full address, so it loads from the blank window too
      d.head.appendChild(c);
    }
    d.body.style.cssText = "margin:0;background:#0b0b0f;overflow:hidden";
    d.body.appendChild(P);
    d.addEventListener("keydown", onKey);
    mini = { win, onTop };
    win.addEventListener("pagehide", () => { if (mini && mini.win === win && !mini.closing) popIn(); });
    document.body.style.overflow = "";
    applyLook();
    if (!onTop) setStatus("Drag this window under your camera");
    kick();
    relisten();
    // Ask for the microphone here in the main tab, where the browser can show its question.
    if (st.mode === "voice" && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {
        setStatus("Microphone blocked. Allow it in the main tab's address bar, then press Start.", "err");
      });
    }
  }

  // Puts the prompter back into the page (when the small window closes or you ask for full screen).
  function popIn() {
    if (!mini) return;
    mini = null;
    document.body.appendChild(P);
    applyLook();
    if (!P.classList.contains("hidden")) document.body.style.overflow = "hidden";
    kick();
    relisten();
  }

  $("popBtn").addEventListener("click", () => {
    if (!mini) { popOut(); return; }
    const w = mini.win;
    mini.closing = true;
    popIn();
    try { w.close(); } catch { /* already closed */ }
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  });

  $("presentBtn").addEventListener("click", () => openPrompter());
  $("miniBtn").addEventListener("click", () => openPrompter(true));
  $("exitBtn").addEventListener("click", closePrompter);
  $("playBtn").addEventListener("click", () => (running ? stop() : start()));
  $("restartBtn").addEventListener("click", () => { restart(); scroller.scrollTop = 0; });
  $("timerBtn").addEventListener("click", () => { st.showTimer = !st.showTimer; save(); applyLook(); });
  const resize = (d) => {
    if (mini) st.miniSize = Math.max(12, Math.min(60, st.miniSize + Math.sign(d) * 2));
    else { st.size = Math.max(24, Math.min(110, st.size + d)); $("size").value = st.size; showSettings(); }
    save(); applyLook();
  };
  $("smallerBtn").addEventListener("click", () => resize(-4));
  $("biggerBtn").addEventListener("click", () => resize(4));
  const speed = (d) => { st.wpm = Math.max(60, Math.min(260, st.wpm + d)); $("wpm").value = st.wpm; showSettings(); updateStats(); save(); applyLook(); };
  $("slowerBtn").addEventListener("click", () => speed(-10));
  $("fasterBtn").addEventListener("click", () => speed(10));

  // Keyboard: Space start/pause, T timer, ↑/↓ move a sentence, +/− text size, Esc exit.
  function onKey(e) {
    if (P.classList.contains("hidden")) return;
    // Keys only count in the window the prompter is in (so typing in the page still works).
    if ((e.target.ownerDocument || e.target) !== P.ownerDocument) return;
    if (e.key === " ") { e.preventDefault(); running ? stop() : start(); }
    else if (e.key === "Escape") closePrompter();
    else if (e.key === "t" || e.key === "T") $("timerBtn").click();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const li = curLine + (e.key === "ArrowDown" ? 1 : -1);
      if (lines[li]) pos = Number(lines[li].querySelector(".w").dataset.i);
    } else if (e.key === "+" || e.key === "=") resize(4);
    else if (e.key === "-") resize(-4);
    else return;
    idleSoon();
  }
  document.addEventListener("keydown", onKey);
})();

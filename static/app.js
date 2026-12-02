/* Naruhodo — PDF選択 → その場で日本語訳＋解説 */

const I18n = (() => {
  let locale = {};
  let fallback = {};
  let lang = "ja";

  function t(key, vars) {
    let s = locale[key] ?? fallback[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars))
        s = s.replaceAll(`{${k}}`, v);
    }
    return s;
  }

  async function load(newLang) {
    try {
      const resp = await fetch(`/locales/${newLang}.json`);
      if (!resp.ok) return;
      const data = await resp.json();
      locale = data;
      lang = newLang;
      if (newLang === "ja") fallback = { ...data };
    } catch {}
    applyDom();
  }

  async function init(uiLang) {
    try {
      const r = await fetch("/locales/ja.json");
      if (r.ok) fallback = await r.json();
    } catch {}
    if (uiLang && uiLang !== "ja") {
      try {
        const r = await fetch(`/locales/${uiLang}.json`);
        if (r.ok) locale = await r.json();
      } catch {}
    } else {
      locale = { ...fallback };
    }
    lang = uiLang || "ja";
    applyDom();
  }

  function applyDom() {
    document.querySelectorAll("[data-i18n]").forEach(el => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    document.querySelectorAll("[data-i18n-title]").forEach(el => {
      el.title = t(el.dataset.i18nTitle);
    });
    document.querySelectorAll("[data-i18n-aria]").forEach(el => {
      el.setAttribute("aria-label", t(el.dataset.i18nAria));
    });
    document.querySelectorAll("[data-i18n-html]").forEach(el => {
      el.innerHTML = t(el.dataset.i18nHtml);
    });
    document.documentElement.lang = lang;
    // 件数入りの aria-label など、静的な data-i18n で表せない箇所の再設定用
    document.dispatchEvent(new Event("i18n-applied"));
  }

  // 翻訳の読み込み完了を待つための Promise。
  // 動的に生成する DOM（メモ一覧など）は data-i18n が効かず、init 前に t() を
  // 呼ぶとキー文字列（"list.empty" 等）がそのまま画面に出てしまうため、
  // 描画側は必ず I18n.ready を await してから t() を使うこと。
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  return {
    t, load, applyDom, ready,
    async init(uiLang) {
      try {
        await init(uiLang);
      } finally {
        markReady();
      }
    },
    get lang() { return lang; },
  };
})();

function appConfirm(msg) {
  return new Promise((resolve) => {
    const d = document.getElementById("confirmDialog");
    const m = document.getElementById("confirmMsg");
    const ok = document.getElementById("confirmOk");
    const cancel = document.getElementById("confirmCancel");
    if (!d) { resolve(confirm(msg)); return; }
    m.textContent = msg;
    function close(result) {
      d.close();
      ok.removeEventListener("click", onOk);
      cancel.removeEventListener("click", onCancel);
      resolve(result);
    }
    function onOk() { close(true); }
    function onCancel() { close(false); }
    ok.addEventListener("click", onOk);
    cancel.addEventListener("click", onCancel);
    d.showModal();
  });
}

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
marked.setOptions({ breaks: true });

// 数式($...$, $$...$$, \(...\), \[...\])を KaTeX で描画する。
// marked が TeX 内の _ や \ を誤って解釈しないよう、いったんプレースホルダに退避し
// Markdown 化＋サニタイズの後で KaTeX 出力に差し替える。
function renderTeX(tex, display) {
  if (window.katex) {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        output: "html",
      });
    } catch (e) {
      /* 失敗時は元の記法をそのまま表示 */
    }
  }
  const d = display ? "$$" : "$";
  const esc = document.createElement("div");
  esc.textContent = d + tex + d;
  return esc.innerHTML;
}

function renderMarkdown(md) {
  let src = md || "";
  const math = [];
  const stash = (tex, display) => {
    const token = `@@KATEX${math.length}@@`;
    math.push({ tex: tex.trim(), display });
    return token;
  };
  src = src
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
    .replace(/\$([^\s$][^$\n]*?)\$/g, (_, t) => stash(t, false));

  let html;
  if (window.marked) {
    html = marked.parse(src);
    if (window.DOMPurify) html = DOMPurify.sanitize(html);
  } else {
    const div = document.createElement("div");
    div.textContent = src;
    html = `<pre>${div.innerHTML}</pre>`;
  }

  return html.replace(/@@KATEX(\d+)@@/g, (_, i) => {
    const m = math[+i];
    return m ? renderTeX(m.tex, m.display) : "";
  });
}

const els = {
  openBtn: document.getElementById("openBtn"),
  fileInput: document.getElementById("fileInput"),
  fileName: document.getElementById("fileName"),
  status: document.getElementById("status"),
  pdfPane: document.getElementById("pdfPane"),
  viewport: document.getElementById("pdfViewport"),
  container: document.getElementById("pdfContainer"),
  results: document.getElementById("results"),
  fab: document.getElementById("explainFab"),
  resizer: document.getElementById("resizer"),
  sidePane: document.getElementById("sidePane"),
  modelSelect: document.getElementById("modelSelect"),
};


/* ---------- 解説モード切替 ---------- */
const ExplainMode = (() => {
  const MODES = ["explain", "summarize", "math", "critical", "relate"];
  const KEYS = ["mode.explain", "mode.summarize", "mode.math", "mode.critical", "mode.relate"];
  let idx = 0;
  const btn = document.getElementById("modeBtn");

  function update() {
    if (btn) btn.textContent = I18n.t(KEYS[idx]);
    if (els.fab) els.fab.textContent = I18n.t(KEYS[idx]) + " ⌘E";
  }

  function set(i) {
    idx = Math.max(0, Math.min(MODES.length - 1, i));
    update();
    if (btn) {
      btn.classList.remove("flash");
      void btn.offsetWidth;
      btn.classList.add("flash");
    }
  }

  function next() {
    set((idx + 1) % MODES.length);
  }

  function current() { return MODES[idx]; }

  if (btn) btn.addEventListener("click", next);

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= MODES.length) {
      e.preventDefault();
      set(n - 1);
    }
  });

  return { current, next, set, update };
})();


/* ---------- ローカルLLM(Ollama) セットアップ確認 ＋ モデル切替 ---------- */
// ヘッダーの <select> にインストール済みモデルを並べ、選んだら /api/model で
// 即座に切り替える（サーバが設定ファイルへ永続化）。Ollama 未起動・モデル
// 未取得のときは従来どおり結果欄にセットアップ案内を出す。
const Model = (() => {
  const sel = els.modelSelect;

  function showGuide(s) {
    const guide = document.createElement("div");
    guide.className = "card";
    if (!s.running) {
      guide.innerHTML = '<div class="body"></div>';
      guide.querySelector(".body").innerHTML = renderMarkdown(
        I18n.t("setup.title") + "\n\n" + I18n.t("setup.body")
      );
    } else {
      guide.innerHTML =
        '<div class="body"></div>' +
        '<div class="toolbar"><button class="pullBtn">' + I18n.t("model.download_btn", { model: s.model }) + '</button></div>';
      guide.querySelector(".body").innerHTML = renderMarkdown(
        I18n.t("setup.model_needed_title") + "\n\n" + I18n.t("setup.model_needed_body")
      );
      guide.querySelector(".pullBtn").onclick = async (ev) => {
        const btn = ev.target;
        btn.disabled = true;
        btn.textContent = I18n.t("model.downloading");
        const body = guide.querySelector(".body");
        try {
          const resp = await fetch("/api/pull-model", { method: "POST" });
          const reader = resp.body.getReader();
          const dec = new TextDecoder();
          let log = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            log += dec.decode(value, { stream: true });
            body.textContent = log;
          }
          if (log.includes("✅")) {
            setTimeout(() => location.reload(), 1500);
          } else {
            btn.disabled = false;
            btn.textContent = I18n.t("model.retry");
          }
        } catch (e) {
          body.textContent = I18n.t("model.error", { msg: e.message });
          btn.disabled = false;
          btn.textContent = I18n.t("model.retry");
        }
      };
    }
    els.results.prepend(guide);
  }

  function populate(s) {
    if (!sel) return;
    const models = s.models || [];
    if (!s.running || !models.length) {
      sel.hidden = true;
      return;
    }
    sel.innerHTML = "";
    // 現在のモデルが一覧に無ければ（タグ違い・未取得など）先頭に補っておく
    if (s.model && !models.includes(s.model)) {
      const o = document.createElement("option");
      o.value = s.model;
      o.textContent = s.model + (s.model_present ? "" : I18n.t("model.not_fetched"));
      sel.appendChild(o);
    }
    for (const name of models) {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name;
      sel.appendChild(o);
    }
    sel.value = s.model || models[0];
    sel.hidden = false;
  }

  async function refresh() {
    try {
      const r = await fetch("/api/llm-status");
      if (!r.ok) return;
      const s = await r.json();
      populate(s);
      if (!(s.running && s.model_present)) showGuide(s);
    } catch {}
  }

  if (sel) {
    sel.addEventListener("change", async () => {
      const model = sel.value;
      els.status.textContent = I18n.t("model.switching");
      try {
        const r = await fetch("/api/model", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model }),
        });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const s = await r.json();
        els.status.textContent = I18n.t("model.switched", { name: s.model || model });
        if (!s.model_present)
          showGuide({ running: true, model: s.model, model_present: false });
      } catch (e) {
        els.status.textContent = I18n.t("model.switch_failed", { msg: e.message });
      }
    });
  }

  refresh();
  return { refresh };
})();

/* ---------- PDF 読み込み ---------- */
els.openBtn.onclick = () => els.fileInput.click();
els.fileInput.onchange = (e) => {
  if (e.target.files[0]) loadPdf(e.target.files[0]);
};
["dragover", "dragleave", "drop"].forEach((ev) =>
  els.pdfPane.addEventListener(ev, (e) => {
    e.preventDefault();
    els.pdfPane.classList.toggle("dragover", ev === "dragover");
    if (ev === "drop" && e.dataTransfer.files[0]) loadPdf(e.dataTransfer.files[0]);
  })
);

let pdfDoc = null;
let currentPdfId = null;
let zoom = 1; // 確定ズーム（ページはこの倍率で描画済み）
let live = 1; // ジェスチャ中の一時的な見た目倍率（確定描画に対する相対）
let natW = 0;
let natH = 0; // 確定描画時のコンテンツ自然サイズ(px)
let renderToken = 0;
let loadToken = 0;
const ZOOM_MIN = 0.4;
const ZOOM_MAX = 5;
const clampZoom = (z) => Math.min(Math.max(z, ZOOM_MIN), ZOOM_MAX);
const PAD = 24; // 余白(基準px)
const GAP = 16; // ページ間隔(基準px)

// 余白・間隔もズームに比例させる。これでライブ(transform)時の幾何と
// 確定再描画後の幾何が完全一致し、スワップ時の位置ズレが出ない。
function applySpacing(z) {
  els.container.style.padding = PAD * z + "px";
  els.container.style.gap = GAP * z + "px";
}

let liveOffsetX = 0;
function resetLive() {
  live = 1;
  liveOffsetX = 0;
  els.container.style.transform = "";
  els.container.style.width = "";
  els.container.style.minWidth = "";
  els.viewport.style.display = ""; // CSS の display:contents に戻す
  els.viewport.style.width = "";
  els.viewport.style.height = "";
}

function pageScale(page, paneW) {
  const base = page.getViewport({ scale: 1 });
  return Math.min(Math.max(paneW, 360), 1200) / base.width;
}

// 1ページ分の要素を生成し描画まで完了させて返す（DOM未挿入でも可）
async function renderPageNode(page, scale, dpr) {
  const viewport = page.getViewport({ scale });
  const wrap = document.createElement("div");
  wrap.className = "pageWrap";
  wrap.style.width = viewport.width + "px";
  wrap.style.height = viewport.height + "px";
  wrap.style.setProperty("--scale-factor", scale);

  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = viewport.width + "px";
  canvas.style.height = viewport.height + "px";

  const textLayer = document.createElement("div");
  textLayer.className = "textLayer";
  textLayer.style.setProperty("--scale-factor", scale);

  wrap.appendChild(canvas);
  wrap.appendChild(textLayer);

  await page.render({
    canvasContext: canvas.getContext("2d"),
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  }).promise;
  const tc = await page.getTextContent();
  await pdfjsLib.renderTextLayer({
    textContentSource: tc,
    container: textLayer,
    viewport,
  }).promise;
  const textItemIndexes = tc.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => (item.str || "").trim())
    .map(({ index }) => index);
  const spans = [...textLayer.querySelectorAll("span")].filter((s) =>
    (s.textContent || "").trim()
  );
  spans.forEach((span, i) => {
    if (textItemIndexes[i] !== undefined) {
      span.dataset.itemIndex = String(textItemIndexes[i]);
    }
  });
  wrap._pageText = tc.items.map((i) => i.str).join(" ");
  wrap._textItems = tc.items.map((item, i) => {
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(item.height * scale) || 1;
    const style = tc.styles && tc.styles[item.fontName];
    let fontAscent = fontHeight;
    if (style && style.ascent) fontAscent = style.ascent * fontHeight;
    else if (style && style.descent) fontAscent = (1 + style.descent) * fontHeight;
    const width = Math.abs(item.width * scale) || Math.max(1, (item.str || "").length * fontHeight * 0.45);
    const left = tx[4];
    const top = tx[5] - fontAscent;
    return {
      index: i,
      str: item.str || "",
      hasEOL: !!item.hasEOL,
      rel: {
        left,
        top,
        width,
        height: fontHeight,
      },
    };
  });
  return wrap;
}

// 初回ロード用: 空状態からページを順次追加（ここはチラつき対象外）
async function renderAll() {
  if (!pdfDoc) return false;
  const token = ++renderToken;
  els.container.innerHTML = "";
  resetLive();
  applySpacing(zoom);
  const paneW = els.pdfPane.clientWidth - 48;
  const dpr = window.devicePixelRatio || 1;
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    if (token !== renderToken) return false;
    const page = await pdfDoc.getPage(n);
    const node = await renderPageNode(page, pageScale(page, paneW) * zoom, dpr);
    if (token !== renderToken) return false;
    els.container.appendChild(node);
  }
  natW = els.container.scrollWidth;
  natH = els.container.scrollHeight;
  els.status.textContent = zoom !== 1 ? `${Math.round(zoom * 100)}%` : "";
  if (typeof calcFitWidthZoom === "function") calcFitWidthZoom().then(() => {
    if (typeof syncFitBtn === "function") syncFitBtn();
  });
  return true;
}

// ArrayBuffer から描画（id・名前は確定済み前提）。getDocument は buf を
// 消費しうるので、ハッシュ計算・キャッシュ送信は呼び出し側で先に済ませる。
const switchOverlay = document.getElementById("switchOverlay");
function fadeIn() {
  return new Promise((r) => {
    if (!switchOverlay) { r(); return; }
    switchOverlay.classList.add("active");
    setTimeout(r, 180);
  });
}
function fadeOut() {
  if (!switchOverlay) return;
  switchOverlay.classList.remove("active");
}

let isFirstPdf = true;
async function openPdfBuffer(buf, name, id) {
  const token = ++loadToken;
  if (!(await Memo.flush())) return false;
  if (token !== loadToken) return false;

  const switching = !isFirstPdf && pdfDoc;
  if (switching) await fadeIn();
  isFirstPdf = false;

  clearTimeout(commitTimer);
  if (typeof PdfSelection !== "undefined") PdfSelection.clear();
  els.fab.hidden = true;
  els.fileName.textContent = name;
  els.fileName.classList.remove("muted");
  els.status.textContent = I18n.t("pdf.loading");
  els.container.innerHTML = "";
  Bookmarks.load(id);
  Conversations.load(id);
  Ask.reset();
  const doc = await pdfjsLib.getDocument({
    data: buf,
    cMapUrl: "https://unpkg.com/pdfjs-dist@3.11.174/cmaps/",
    cMapPacked: true,
  }).promise;
  if (token !== loadToken) {
    try { await doc.destroy(); } catch {}
    if (switching) fadeOut();
    return false;
  }
  pdfDoc = doc;
  currentPdfId = id;
  zoom = 1;
  live = 1;
  els.pdfPane.scrollTop = 0;
  if (typeof PageNav !== "undefined") PageNav.show(doc.numPages);
  if (fitPageBtn) fitPageBtn.hidden = false;
  fetch("/api/last-pdf", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name }),
  }).catch(() => {});
  const rendered = await renderAll();
  if (token !== loadToken || !rendered) {
    if (switching) fadeOut();
    return false;
  }
  await Memo.openForPdf(id, name);
  if (token !== loadToken) {
    if (switching) fadeOut();
    return false;
  }
  Bookmarks.renderMarkers();
  Finder.refresh();
  References.scan();
  els.pdfPane.focus();
  if (switching) fadeOut();
  return true;
}

// PDF 本体をローカル（自Mac内のサーバ）にキャッシュ。失敗しても描画は継続。
function cachePdf(id, buf) {
  fetch("/api/pdf/" + id, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body: buf,
  }).catch((e) => console.warn("[pdf-cache] 保存失敗", e));
}

async function loadPdf(file) {
  if (file.type && file.type !== "application/pdf") {
    els.status.textContent = I18n.t("pdf.not_pdf");
    return;
  }
  const buf = await file.arrayBuffer();
  const id = await sha256Id(buf.slice(0));
  cachePdf(id, buf.slice(0)); // 別コピーを保存（buf は描画で消費されるため）
  await openPdfBuffer(buf, file.name, id);
}

// キャッシュ済み PDF を id で復元（リロード時 / 一覧クリック時）。
// 未キャッシュなら false を返し、ビューワは触らない。
async function loadPdfFromCache(id, name) {
  try {
    const r = await fetch("/api/pdf/" + id);
    if (!r.ok) return false;
    const buf = await r.arrayBuffer();
    await openPdfBuffer(buf, name || "document.pdf", id);
    return true;
  } catch {
    return false;
  }
}

/* ---------- ズーム（ピンチ中はtransformで即追従 → 離したら再描画で鮮明化） ---------- */
let commitTimer = null;

// ジェスチャ中: CSS transform で即座に拡縮（60fps）。スクロール範囲は
// #pdfViewport を実寸で確保。指を止めたら commitZoom で pdf.js 再描画。
function liveZoom(targetEff, cxv, cyv) {
  if (!pdfDoc || !natW) return;
  targetEff = clampZoom(targetEff);
  const effOld = zoom * live;
  if (Math.abs(targetEff - effOld) < 1e-4) return;
  const sOld = live;
  live = targetEff / zoom;
  const ratio = live / sOld;

  const pane = els.pdfPane;
  const scaledW = natW * live;
  const oldOffX = liveOffsetX;
  liveOffsetX = scaledW < pane.clientWidth ? (pane.clientWidth - scaledW) / 2 : 0;

  els.container.style.width = natW + "px";
  els.container.style.minWidth = "0";
  els.container.style.transform = liveOffsetX > 0
    ? `translate(${liveOffsetX}px, 0) scale(${live})`
    : `scale(${live})`;
  els.container.style.transformOrigin = "0 0";
  els.viewport.style.display = "block";
  els.viewport.style.width = Math.max(scaledW, pane.clientWidth) + "px";
  els.viewport.style.height = natH * live + "px";

  const sl = pane.scrollLeft, st = pane.scrollTop;
  const docX = sl + cxv - oldOffX;
  const docY = st + cyv;
  pane.scrollLeft = docX * ratio - cxv + liveOffsetX;
  pane.scrollTop = docY * ratio - cyv;
  els.status.textContent = I18n.t("pdf.zoom", { pct: Math.round(targetEff * 100) });

  renderToken++; // 進行中の再描画を無効化
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commitZoom, 200);
  if (typeof syncFitBtn === "function") syncFitBtn();
}

async function commitZoom() {
  if (!pdfDoc) return;
  if (typeof PdfSelection !== "undefined") PdfSelection.clear();
  const eff = clampZoom(zoom * live);
  const token = ++renderToken; // 進行中描画を無効化＆自分の番号
  const paneW = els.pdfPane.clientWidth - 48;
  const dpr = window.devicePixelRatio || 1;

  // 古い（transformで拡大中の）表示は残したまま、裏で全ページを新倍率で生成
  const nodes = [];
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    const page = await pdfDoc.getPage(n);
    const node = await renderPageNode(page, pageScale(page, paneW) * eff, dpr);
    if (token !== renderToken) return; // 途中で新しいピンチ → この結果は破棄
    nodes.push(node);
  }

  const pane = els.pdfPane;
  const keepL = pane.scrollLeft;
  const keepT = pane.scrollTop;
  zoom = eff;
  els.fab.hidden = true;
  els.container.replaceChildren(...nodes);
  resetLive();
  applySpacing(zoom);
  natW = els.container.scrollWidth;
  natH = els.container.scrollHeight;
  pane.scrollLeft = keepL;
  pane.scrollTop = keepT;
  els.status.textContent = zoom !== 1 ? `${Math.round(zoom * 100)}%` : "";
  Bookmarks.renderMarkers();
  Finder.refresh();
  References.scan();
  if (typeof syncFitBtn === "function") syncFitBtn();
}

els.pdfPane.addEventListener(
  "wheel",
  (e) => {
    if (!pdfDoc || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const r = els.pdfPane.getBoundingClientRect();
    const isWheel = Math.abs(e.deltaY) > 10;
    const factor = isWheel
      ? (e.deltaY > 0 ? 1 / 1.10 : 1.10)
      : Math.exp(-e.deltaY * 0.01);
    liveZoom(
      zoom * live * factor,
      e.clientX - r.left,
      e.clientY - r.top
    );
  },
  { passive: false }
);

document.addEventListener("keydown", (e) => {
  if (!pdfDoc || !(e.metaKey || e.ctrlKey)) return;
  const r = els.pdfPane.getBoundingClientRect();
  const c = [r.width / 2, r.height / 2];
  const eff = zoom * live;
  if (e.key === "0") { e.preventDefault(); liveZoom(1, ...c); }
  else if (e.key === "]") { e.preventDefault(); liveZoom(eff * 1.15, ...c); }
  else if (e.key === "[") { e.preventDefault(); liveZoom(eff / 1.15, ...c); }
});

/* ---------- ページフィット ---------- */
const fitPageBtn = document.getElementById("fitPageBtn");
let fitWidthZoom = 1;

async function calcFitWidthZoom() {
  if (!pdfDoc) return;
  const paneW = els.pdfPane.clientWidth - 48;
  const page = await pdfDoc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const bs = pageScale(page, paneW);
  fitWidthZoom = paneW / (base.width * bs);
}

function syncFitBtn() {
  if (!fitPageBtn) return;
  const eff = zoom * live;
  fitPageBtn.classList.toggle("active", Math.abs(eff - fitWidthZoom) < 0.02);
}

async function fitPage() {
  if (!pdfDoc) return;
  const pane = els.pdfPane;
  const r = pane.getBoundingClientRect();
  const c = [r.width / 2, r.height / 2];
  const eff = zoom * live;

  if (Math.abs(eff - fitWidthZoom) < 0.02) {
    const paneW = pane.clientWidth;
    const paneH = pane.clientHeight;
    const curPage = PageNav ? PageNav.currentPage() : 1;
    const page = await pdfDoc.getPage(curPage);
    const base = page.getViewport({ scale: 1 });
    const baseScale = pageScale(page, paneW - 48);
    const renderedW = base.width * baseScale;
    const renderedH = base.height * baseScale;
    const fitW = (paneW - 48) / renderedW;
    const fitH = (paneH - 48) / renderedH;
    const target = clampZoom(Math.min(fitW, fitH));
    liveZoom(target, ...c);
    requestAnimationFrame(() => {
      if (typeof PageNav !== "undefined") PageNav.jumpTo(curPage);
    });
  } else {
    liveZoom(fitWidthZoom, ...c);
  }
}
if (fitPageBtn) {
  fitPageBtn.addEventListener("click", fitPage);
}

/* ---------- ページナビ ---------- */
const PageNav = (() => {
  const nav = document.getElementById("pageNav");
  const input = document.getElementById("pageInput");
  const total = document.getElementById("pageTotal");
  if (!nav || !input || !total) return { show() {}, update() {} };

  function show(numPages) {
    input.max = numPages;
    input.value = 1;
    total.textContent = numPages;
    nav.hidden = false;
  }

  function currentPage() {
    const wraps = els.container.querySelectorAll(".pageWrap");
    const pr = els.pdfPane.getBoundingClientRect();
    const target = pr.top + pr.height * 0.3;
    for (let i = wraps.length - 1; i >= 0; i--) {
      if (wraps[i].getBoundingClientRect().top <= target) return i + 1;
    }
    return 1;
  }

  function update() {
    if (nav.hidden || !pdfDoc) return;
    const p = currentPage();
    if (document.activeElement !== input) input.value = p;
  }

  function jumpTo(page) {
    const wraps = els.container.querySelectorAll(".pageWrap");
    const idx = Math.max(0, Math.min(page - 1, wraps.length - 1));
    const wrap = wraps[idx];
    if (!wrap) return;
    const pr = els.pdfPane.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    els.pdfPane.scrollTop += wr.top - pr.top;
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      jumpTo(parseInt(input.value, 10) || 1);
      els.pdfPane.focus();
    }
  });
  input.addEventListener("blur", () => update());
  els.pdfPane.addEventListener("scroll", () => update());

  return { show, update, jumpTo, currentPage };
})();

/* ---------- PDF クリックでフォーカスを取る ---------- */
els.pdfPane.addEventListener("pointerdown", () => {
  els.pdfPane.focus();
});

/* ---------- vim 風スクロール (hjkl) + ページ送り ---------- */
document.addEventListener("keydown", (e) => {
  if (!pdfDoc || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  const inEditor = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  const isArrow = e.key === "ArrowLeft" || e.key === "ArrowRight";
  if (inEditor && !isArrow) return;
  const pdfFocused = els.pdfPane.contains(document.activeElement) || document.activeElement === els.pdfPane || document.activeElement === document.body;
  if (isArrow && !pdfFocused) return;
  const step = 60;
  const page = els.pdfPane.clientHeight * 0.8;
  switch (e.key) {
    case "j": els.pdfPane.scrollTop += step; break;
    case "k": els.pdfPane.scrollTop -= step; break;
    case "h": els.pdfPane.scrollLeft -= step; break;
    case "l": els.pdfPane.scrollLeft += step; break;
    case "d": els.pdfPane.scrollTop += page; break;
    case "u": els.pdfPane.scrollTop -= page; break;
    case "ArrowLeft": {
      if (typeof PageNav !== "undefined") {
        const p = PageNav.currentPage();
        if (p > 1) PageNav.jumpTo(p - 1);
      }
      break;
    }
    case "ArrowRight": {
      if (typeof PageNav !== "undefined" && pdfDoc) {
        const p = PageNav.currentPage();
        if (p < pdfDoc.numPages) PageNav.jumpTo(p + 1);
      }
      break;
    }
    default: return;
  }
  e.preventDefault();
});

/* ---------- PDF テキスト選択（独自選択） ---------- */
// 数式の斜体（𝑄 等の BMP 外文字）は UTF-16 サロゲートペアで表現される。
// 単純な substring/slice が片割れだけ残すと、サーバ側で UTF-8 エンコードに
// 失敗する（surrogates not allowed）ため、孤立サロゲートを除いて返す。
function sanitize(s) {
  return (s || "").replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ""
  );
}
function safeSlice(s, n) {
  if (!s) return "";
  let cut = Math.min(n, s.length);
  const c = s.charCodeAt(cut - 1);
  if (cut < s.length && c >= 0xD800 && c <= 0xDBFF) cut--; // 高サロゲートで終わるなら一つ戻す
  return sanitize(s.slice(0, cut));
}

function pageTextItems(wrap) {
  const items = wrap._textItems || [];
  const wr = wrap.getBoundingClientRect();
  const sx = wr.width / (wrap.offsetWidth || wr.width || 1);
  const sy = wr.height / (wrap.offsetHeight || wr.height || 1);
  const pageIndex = [...els.container.children].indexOf(wrap);
  return items
    .map((item) => {
      if (!item || !item.str.trim()) return null;
      const rel = item.rel || {};
      if (!rel.width || !rel.height) return null;
      const r = {
        left: wr.left + rel.left * sx,
        top: wr.top + rel.top * sy,
        width: rel.width * sx,
        height: rel.height * sy,
      };
      r.right = r.left + r.width;
      r.bottom = r.top + r.height;
      return {
        ...item,
        wrap,
        pageIndex,
        rect: r,
        rel: {
          left: rel.left,
          top: rel.top,
          width: rel.width,
          height: rel.height,
        },
        cx: r.left + r.width / 2,
        cy: r.top + r.height / 2,
      };
    })
    .filter(Boolean);
}

function sliceByCodePoint(s, from, to) {
  return Array.from(s || "").slice(from, to).join("");
}

function itemSlice(item, from, to) {
  const chars = Array.from(item.str || "");
  const a = Math.max(0, Math.min(chars.length, from));
  const b = Math.max(a, Math.min(chars.length, to));
  const leftRatio = chars.length ? a / chars.length : 0;
  const rightRatio = chars.length ? b / chars.length : 1;
  const left = item.rect.left + item.rect.width * leftRatio;
  const width = item.rect.width * (rightRatio - leftRatio);
  return {
    ...item,
    str: sliceByCodePoint(item.str, a, b),
    rect: {
      left,
      right: left + width,
      top: item.rect.top,
      bottom: item.rect.bottom,
      width,
      height: item.rect.height,
    },
    rel: {
      ...item.rel,
      left: item.rel.left + item.rel.width * leftRatio,
      width: item.rel.width * (rightRatio - leftRatio),
    },
    cx: left + width / 2,
  };
}

function selectedTextFromItems(items) {
  items = items.filter((i) => (i.str || "").trim());
  if (!items.length) return "";
  const lines = [];
  let cur = [];
  let lastCy = null;
  const lineTol = Math.max(4, median(items.map((i) => i.rect.height)) * 0.65);
  for (const item of items) {
    if (lastCy !== null && Math.abs(item.cy - lastCy) > lineTol) {
      lines.push(cur);
      cur = [];
    }
    cur.push(item);
    lastCy = lastCy === null ? item.cy : (lastCy * 0.7 + item.cy * 0.3);
  }
  if (cur.length) lines.push(cur);
  return sanitize(
    lines
      .map((line) =>
        line
          .sort((a, b) => a.rect.left - b.rect.left)
          .map((i) => i.str)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean)
      .join("\n")
      .replace(/-\n(?=[a-z])/g, "")
      .trim()
  );
}

function median(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
}

function selectionContext(items) {
  const wrap = items[0] && items[0].wrap;
  if (!wrap) return "";
  const indexes = items.filter((i) => i.wrap === wrap).map((i) => i.index);
  const first = Math.max(0, Math.min(...indexes) - 18);
  const last = Math.min((wrap._textItems || []).length - 1, Math.max(...indexes) + 18);
  return safeSlice(
    (wrap._textItems || [])
      .slice(first, last + 1)
      .map((i) => i.str)
      .join(" "),
    1800
  );
}

const PdfSelection = (() => {
  let drag = null;
  let current = null;

  function clear() {
    document.querySelectorAll(".select-hit").forEach((el) => el.remove());
    current = null;
    els.fab.hidden = true;
  }

  function point(e) {
    return { x: e.clientX, y: e.clientY };
  }

  function draw(items) {
    document.querySelectorAll(".select-hit").forEach((el) => el.remove());
    for (const item of items.filter((i) => (i.str || "").trim() && i.rel.width > 0)) {
      const h = document.createElement("div");
      h.className = "select-hit";
      h.style.left = item.rel.left + "px";
      h.style.top = item.rel.top + "px";
      h.style.width = item.rel.width + "px";
      h.style.height = item.rel.height + "px";
      item.wrap.appendChild(h);
    }
  }

  function allItems() {
    return [...els.container.querySelectorAll(".pageWrap")]
      .flatMap((wrap) => pageTextItems(wrap))
      .sort((a, b) => a.pageIndex - b.pageIndex || a.index - b.index);
  }

  function itemOrder(item) {
    return item.pageIndex * 100000 + item.index;
  }

  function charOffset(item, x) {
    const chars = Array.from(item.str || "");
    if (!chars.length || !item.rect.width) return 0;
    const ratio = Math.max(0, Math.min(1, (x - item.rect.left) / item.rect.width));
    return Math.round(ratio * chars.length);
  }

  function anchorAt(p, items) {
    let best = null;
    let bestScore = Infinity;
    for (const item of items) {
      const r = item.rect;
      const dx = p.x < r.left ? r.left - p.x : p.x > r.right ? p.x - r.right : 0;
      const dy = p.y < r.top ? r.top - p.y : p.y > r.bottom ? p.y - r.bottom : 0;
      const verticalPenalty = p.y >= r.top - r.height * 0.6 && p.y <= r.bottom + r.height * 0.6 ? 0 : 2000;
      const score = dy * 6 + dx + verticalPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = item;
      }
    }
    if (!best) return null;
    return { item: best, offset: charOffset(best, p.x), order: itemOrder(best) };
  }

  function collect(a, b) {
    const items = allItems();
    const start = anchorAt(a, items);
    const end = anchorAt(b, items);
    if (!start || !end) return [];

    let first = start;
    let last = end;
    if (
      first.order > last.order ||
      (first.order === last.order && first.offset > last.offset)
    ) {
      first = end;
      last = start;
    }

    if (first.order === last.order) {
      const frag = itemSlice(first.item, first.offset, last.offset);
      return frag.str.trim() ? [frag] : [];
    }

    const out = [];
    for (const item of items) {
      const order = itemOrder(item);
      if (order < first.order || order > last.order) continue;
      const len = Array.from(item.str || "").length;
      if (order === first.order) out.push(itemSlice(item, first.offset, len));
      else if (order === last.order) out.push(itemSlice(item, 0, last.offset));
      else out.push(item);
    }
    return out.filter((item) => (item.str || "").trim());
  }

  function finish(e) {
    if (!drag) return;
    const end = point(e);
    const items = collect(drag.start, end);
    drag = null;
    if (!items.length) {
      clear();
      return;
    }
    draw(items);
    const rects = items.map((i) => i.rect);
    const rect = {
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    current = {
      text: selectedTextFromItems(items),
      rect,
      context: selectionContext(items),
    };
    if (!current.text) {
      clear();
      return;
    }
    els.fab.style.left = Math.max(8, rect.left) + "px";
    els.fab.style.top = rect.bottom + 8 + "px";
    ExplainMode.update();
    els.fab.hidden = false;
    els.fab._payload = current;
  }

  els.pdfPane.addEventListener("pointerdown", (e) => {
    if (!pdfDoc || e.button !== 0 || e.target.closest("button,input,textarea,select,.bookmark-marker,.bookmark-guide,.cite-link")) return;
    const wrap = e.target.closest(".pageWrap");
    if (!wrap) return;
    window.getSelection()?.removeAllRanges();
    clear();
    drag = { start: point(e), pointerId: e.pointerId };
    els.pdfPane.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  els.pdfPane.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const items = collect(drag.start, point(e));
    draw(items);
    e.preventDefault();
  });

  els.pdfPane.addEventListener("pointerup", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    finish(e);
    els.pdfPane.releasePointerCapture(e.pointerId);
    e.preventDefault();
  });

  els.pdfPane.addEventListener("pointercancel", clear);

  return {
    current: () => current,
    clear,
  };
})();

function currentSelection() {
  return PdfSelection.current();
}

document.addEventListener("mousedown", (e) => {
  if (e.target !== els.fab && !e.target.closest(".pageWrap")) PdfSelection.clear();
});
els.pdfPane.addEventListener("scroll", () => {
  els.fab.hidden = true;
});

els.fab.onclick = () => {
  els.fab.hidden = true;
  const s = els.fab._payload;
  if (s) explain(s.text, s.context, ExplainMode.current());
};

// ⌘/Ctrl + C — PDF選択テキストをクリップボードにコピー
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
    const s = currentSelection();
    if (s) {
      e.preventDefault();
      navigator.clipboard.writeText(s.text);
      els.status.textContent = I18n.t("pdf.copied");
    }
  }
});

// ⌘/Ctrl + E
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "e") {
    e.preventDefault();
    const s = currentSelection();
    if (s) {
      els.fab.hidden = true;
      explain(s.text, s.context, ExplainMode.current());
    }
  }
});

// ⌘/Ctrl + Shift + E — 選択テキストをメモに引用追加
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "e") {
    e.preventDefault();
    const s = currentSelection();
    if (s && s.text) {
      els.fab.hidden = true;
      Memo.appendText(s.text);
      els.status.textContent = I18n.t("memo.quote_added");
    }
  }
});

/* ---------- 会話履歴の保存・復元 ---------- */
const Conversations = (() => {
  const MAX_ITEMS = 100;
  let pdfId = null;
  let items = []; // [{type, src, body}]
  let saveTimer = null;

  function persist() {
    if (!pdfId) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fetch("/api/conversations/" + pdfId, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      }).catch(() => {});
    }, 500);
  }

  function push(type, src, body) {
    if (body.startsWith("> ⚠️")) return;
    items.push({ type, src, body });
    if (items.length > MAX_ITEMS) items = items.slice(-MAX_ITEMS);
    persist();
  }

  function renderCard(item) {
    const card = document.createElement("div");
    card.className = "card" + (item.type === "ask" ? " ask" : "");
    card.innerHTML = `
      <div class="src"></div>
      <div class="body"></div>
      <div class="toolbar"><button class="copyBtn">${
        item.type === "ask" ? I18n.t("ask.copy") : I18n.t("explain.copy")
      }</button></div>`;
    card.querySelector(".src").textContent = item.src;
    card.querySelector(".body").innerHTML = renderMarkdown(item.body);
    card.querySelector(".copyBtn").onclick = (ev) => {
      const prefix = item.type === "ask" ? `## Q\n${item.src}\n\n## A\n` : `> ${item.src}\n\n`;
      navigator.clipboard.writeText(prefix + item.body);
      ev.target.textContent = item.type === "ask" ? I18n.t("ask.copied") : I18n.t("explain.copied");
      setTimeout(() => {
        ev.target.textContent = item.type === "ask" ? I18n.t("ask.copy") : I18n.t("explain.copy");
      }, 1500);
    };
    return card;
  }

  async function load(id) {
    pdfId = id;
    items = [];
    els.results.innerHTML = "";
    try {
      const r = await fetch("/api/conversations/" + id);
      if (!r.ok) return;
      const data = await r.json();
      items = data.items || [];
    } catch { return; }
    if (!items.length) {
      const base = I18n.t("explain.empty_hint");
      const askForm = document.getElementById("askForm");
      const askHint = (askForm && !askForm.hidden) ? "<br />" + I18n.t("explain.empty_hint_ask") : "";
      els.results.innerHTML = '<div class="empty">' + base + askHint + '</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of items) frag.appendChild(renderCard(item));
    els.results.appendChild(frag);
    requestAnimationFrame(() => { els.results.scrollTop = els.results.scrollHeight; });
  }

  function reset() {
    pdfId = null;
    items = [];
  }

  return { load, push, reset };
})();

/* 新しいカードを画面の上端から始める。生成中は追従スクロールしない（読んでいる位置を動かさない）。
   カードが短いうちは下に余白がなく上端まで送れないので、カードの後ろに空白を置き、
   カードが伸びた分だけ空白を縮める（全体の高さが変わらないので表示位置も動かない）。 */
let cardSpacerObserver = null;
function scrollCardIntoView(card) {
  const results = els.results;
  const cs = getComputedStyle(results);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const cardGap = parseFloat(getComputedStyle(card).marginBottom) || 0;

  let spacer = results.querySelector(".cardSpacer");
  if (!spacer) {
    spacer = document.createElement("div");
    spacer.className = "cardSpacer";
    spacer.setAttribute("aria-hidden", "true");
  }
  results.appendChild(spacer); // 常に最後のカードの直後に置く

  const fit = () => {
    const room = results.clientHeight - padTop - padBottom - cardGap - card.offsetHeight;
    spacer.style.height = Math.max(0, room) + "px";
  };
  fit();
  if (cardSpacerObserver) cardSpacerObserver.disconnect();
  cardSpacerObserver = new ResizeObserver(fit);
  cardSpacerObserver.observe(card);
  cardSpacerObserver.observe(results);

  const top = card.getBoundingClientRect().top - results.getBoundingClientRect().top - padTop;
  results.scrollTop += top;
}

/* ---------- 解説リクエスト ---------- */
async function explain(text, context, mode) {
  mode = mode || "explain";
  const empty = els.results.querySelector(".empty");
  if (empty) empty.remove();

  const card = document.createElement("div");
  card.className = "card loading";
  card.innerHTML = `
    <div class="src"></div>
    <div class="body"></div>
    <div class="toolbar"><button class="copyBtn">${I18n.t("explain.copy")}</button></div>`;
  card.querySelector(".src").textContent = text;
  const body = card.querySelector(".body");
  body.textContent = I18n.t("explain.generating");
  body.classList.add("waiting");
  els.results.appendChild(card);
  scrollCardIntoView(card);

  let acc = "";
  try {
    const resp = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, context, mode }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${resp.status}`);
    }
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      acc += dec.decode(value, { stream: true });
      body.classList.remove("waiting");
      body.innerHTML = renderMarkdown(acc);
    }
  } catch (e) {
    acc = `> ⚠️ ${e.message}`;
    body.innerHTML = renderMarkdown(acc);
  }
  card.classList.remove("loading");
  if (acc) Conversations.push("explain", text, acc);

  card.querySelector(".copyBtn").onclick = (ev) => {
    navigator.clipboard.writeText(`> ${text}\n\n${acc}`);
    ev.target.textContent = I18n.t("explain.copied");
    setTimeout(() => (ev.target.textContent = I18n.t("explain.copy")), 1500);
  };
}

/* ---------- 内容についての質問（クラウドLLM・論文全文を文脈に） ---------- */

// 全ページの抽出テキストを結合して論文全文を作る。renderPageNode が各 .pageWrap の
// _pageText に保存済みなので、ここでは並べて繋ぐだけ。
function paperFullText() {
  return [...els.container.querySelectorAll(".pageWrap")]
    .map((w) => w._pageText || "")
    .join("\n\n")
    .trim();
}

const Ask = (() => {
  const form = document.getElementById("askForm");
  const input = document.getElementById("askInput");
  const quote = document.getElementById("askQuote");
  const send = document.getElementById("askSend");
  const meta = document.getElementById("askMeta");
  if (!form || !input) return { reset() {} };

  let history = []; // [{role:"user"|"model", text}] — PDF単位の会話履歴
  let quoted = ""; // いま引用中の選択テキスト（送信まで保持）
  let busy = false;
  let paperCachedId = null; // サーバにキャッシュ済みの paper_id

  function autosize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  }
  input.addEventListener("input", autosize);

  // 引用の設定/解除。PDF を選択するとキャプチャし、送信するかクリックするまで保持。
  function setQuote(text) {
    quoted = text || "";
    if (quoted) {
      const short = quoted.replace(/\s+/g, " ").slice(0, 200);
      quote.textContent = "“" + short + (quoted.length > 200 ? "…" : "") + "”";
      quote.title = I18n.t("ask.quote_dismiss");
      quote.hidden = false;
    } else {
      quote.hidden = true;
    }
  }
  // PDF テキストを選択したら引用に取り込む（textarea 入力中も消えないよう保持）。
  document.addEventListener("mouseup", () => {
    const s = currentSelection();
    if (s && s.text) setQuote(s.text);
  });
  quote.addEventListener("click", () => setQuote(""));

  function setFormVisible(visible) {
    form.hidden = !visible;
  }

  async function checkStatus() {
    try {
      const r = await fetch("/api/ask-status");
      if (!r.ok) return;
      const s = await r.json();
      const NAMES = { gemini: "Gemini", openai: "OpenAI", anthropic: "Claude", codex: "Codex", custom: I18n.t("ask.provider_custom") };
      if (s.available) {
        setFormVisible(true);
        meta.textContent = I18n.t("ask.meta_label", { provider: NAMES[s.provider] || s.provider, model: s.model });
      } else {
        setFormVisible(false);
        meta.textContent = "";
      }
    } catch {}
  }

  async function submit() {
    const q = input.value.trim();
    if (!q || busy) return;
    if (!pdfDoc) {
      meta.textContent = I18n.t("ask.open_pdf_first");
      return;
    }
    const selection = quoted;

    busy = true;
    send.disabled = true;
    input.value = "";
    autosize();
    setQuote("");

    const empty = els.results.querySelector(".empty");
    if (empty) empty.remove();
    const card = document.createElement("div");
    card.className = "card ask loading";
    card.innerHTML = `
      <div class="src"></div>
      <div class="body"></div>
      <div class="toolbar"><button class="copyBtn">${I18n.t("ask.copy")}</button></div>`;
    card.querySelector(".src").textContent =
      (selection ? "「" + selection.replace(/\s+/g, " ").slice(0, 200) + "」\n\n" : "") +
      "Q: " + q;
    const body = card.querySelector(".body");
    body.textContent = I18n.t("ask.generating");
    body.classList.add("waiting");
    els.results.appendChild(card);
    scrollCardIntoView(card);

    let acc = "";
    try {
      const needPaper = paperCachedId !== currentPdfId;
      const payload = { question: q, selection, history, paper_id: currentPdfId };
      if (needPaper) payload.paper = paperFullText();
      const resp = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        body.classList.remove("waiting");
        body.innerHTML = renderMarkdown(acc);
      }
      paperCachedId = currentPdfId;
      history.push({
        role: "user",
        text: (selection ? I18n.t("ask.quote_prefix") + selection + "\n" : "") + q,
      });
      history.push({ role: "model", text: acc });
    } catch (e) {
      acc = `> ⚠️ ${e.message}`;
      body.innerHTML = renderMarkdown(acc);
    }
    card.classList.remove("loading");
    const srcText = card.querySelector(".src").textContent;
    if (acc) Conversations.push("ask", srcText, acc);
    card.querySelector(".copyBtn").onclick = (ev) => {
      navigator.clipboard.writeText(`## Q\n${q}\n\n## A\n${acc}`);
      ev.target.textContent = I18n.t("ask.copied");
      setTimeout(() => (ev.target.textContent = I18n.t("ask.copy")), 1500);
    };
    busy = false;
    send.disabled = false;
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  // ⌘/Ctrl+Enter で送信（Enter 単独は改行のまま）。
  input.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  });

  // ⌘/ で質問欄にフォーカス（質問機能有効時のみ）
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "/") {
      if (form.hidden) return;
      e.preventDefault();
      input.focus();
    }
  });

  function reset() {
    history = [];
    paperCachedId = null;
    setQuote("");
  }

  checkStatus();
  return { reset, checkStatus, provider: () => { try { return document.getElementById("askMeta").textContent; } catch { return ""; } } };
})();

/* ---------- AIパネル開閉 ---------- */
(() => {
  const pane = els.sidePane;
  const resizer = els.resizer;
  const checkbox = document.getElementById("settingsAiPanel");
  if (!pane) return;
  let savedW = "";

  function toggle() {
    const hidden = pane.style.display === "none";
    if (hidden) {
      pane.style.display = "";
      if (resizer) resizer.style.display = "";
      if (savedW) pane.style.width = savedW;
    } else {
      savedW = pane.style.width || "";
      pane.style.display = "none";
      if (resizer) resizer.style.display = "none";
    }
    if (checkbox) checkbox.checked = pane.style.display !== "none";
  }

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
      e.preventDefault();
      toggle();
    }
  });

  if (checkbox) checkbox.addEventListener("change", toggle);

  // 標準レイアウトの下パネル（メモ）を AI パネルの左端で止めるため、
  // AI パネル＋リサイザの幅を --side-w として渡す。全幅のままだとメモ右端の
  // 操作ボタン（プレビュー・PDF・削除・閉じる）が AI パネルの下に隠れて押せない。
  if (window.ResizeObserver) {
    const main = document.getElementById("main");
    const sync = () =>
      main.style.setProperty("--side-w", pane.offsetWidth + (resizer ? resizer.offsetWidth : 0) + "px");
    const ro = new ResizeObserver(sync);
    ro.observe(pane);
    if (resizer) ro.observe(resizer);
  }
})();

/* ---------- サイドペイン幅リサイズ ---------- */
let dragging = false;
els.resizer.addEventListener("pointerdown", (e) => {
  dragging = true;
  els.resizer.setPointerCapture(e.pointerId);
  document.body.style.userSelect = "none";
  e.preventDefault();
});
document.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const w = Math.min(Math.max(window.innerWidth - e.clientX, 280), 720);
  els.sidePane.style.width = w + "px";
});
document.addEventListener("pointerup", () => {
  if (!dragging) return;
  dragging = false;
  document.body.style.userSelect = "";
  localStorage.setItem("sidePaneW", els.sidePane.style.width);
});
{
  const savedW = localStorage.getItem("sidePaneW");
  if (savedW) els.sidePane.style.width = savedW;
}

/* ---------- メモパネル幅リサイズ（columnsレイアウト用） ---------- */
(() => {
  const memoResizer = document.getElementById("memoResizer");
  const memoPanel = document.getElementById("memoPanel");
  if (!memoResizer || !memoPanel) return;
  let drag = false;
  memoResizer.addEventListener("pointerdown", (e) => {
    drag = true;
    memoResizer.setPointerCapture(e.pointerId);
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const mainRect = document.getElementById("main").getBoundingClientRect();
    const w = Math.min(Math.max(e.clientX - mainRect.left, 200), 600);
    memoPanel.style.setProperty("--memo-col-w", w + "px");
  });
  document.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = false;
    document.body.style.userSelect = "";
  });
})();

/* ---------- ブックマーク（任意の行に印をつけて行き来する） ---------- */
// 位置は { pageIndex, y(0..1) } で持つので、ズームしても倍率に追従する。
// PDF ごとに localStorage に保存（ローカル完結。PDFキャッシュと同じ思想）。
const Bookmarks = (() => {
  const KEY = (id) => `bookmarks_${id}`; // 旧localStorageキー（オフライン用バックアップ兼・移行元）
  const API = (id) => `/api/bookmarks/${id}`;
  const NEAR = 0.02; // 同位置とみなす許容（ページ高比）
  const btn = document.getElementById("bookmarkBtn");
  let pdfId = null;
  let items = [];

  const cmp = (a, b) => a.pageIndex - b.pageIndex || a.y - b.y;
  const readLocal = (id) => {
    try {
      const a = JSON.parse(localStorage.getItem(KEY(id)) || "[]");
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };

  // サーバ(bookmarks/<id>.json)を正とする。未取得時は localStorage にフォールバックし、
  // サーバが空で旧localStorageに残っていれば一度だけサーバへ移行する。
  async function load(id) {
    pdfId = id;
    items = [];
    updateBadge();
    let serverItems = null;
    try {
      const r = await fetch(API(id));
      if (r.ok) serverItems = (await r.json()).items || [];
    } catch {
      /* オフライン/サーバ不達 */
    }
    if (pdfId !== id) return; // 取得中に別PDFへ切り替わった
    if (serverItems === null) {
      items = readLocal(id); // サーバ不達 → ローカルバックアップ
    } else if (serverItems.length === 0) {
      const local = readLocal(id);
      items = local;
      if (local.length) persist(); // 旧ローカルしおりをサーバへ移行
    } else {
      items = serverItems;
      try {
        localStorage.setItem(KEY(id), JSON.stringify(items)); // オフライン用に控える
      } catch {}
    }
    items.sort(cmp);
    updateBadge();
    renderMarkers(); // fetch 完了後に確実に貼り直す（描画完了前に呼ばれていても）
  }
  function persist() {
    if (!pdfId) return;
    const id = pdfId;
    try {
      localStorage.setItem(KEY(id), JSON.stringify(items)); // オフライン用バックアップ
    } catch {}
    fetch(API(id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    }).catch(() => flash(I18n.t("bookmark.save_failed")));
  }
  function updateBadge() {
    if (btn) {
      btn.textContent = items.length;
      // 見えている件数も読み上げ名に含める（表示とラベルの不一致を解消）
      I18n.ready.then(() => {
        btn.setAttribute("aria-label", I18n.t("bookmark.toggle_aria_count", { count: items.length }));
      });
    }
    const group = document.getElementById("bookmarkGroup");
    if (group) group.classList.toggle("empty", items.length === 0);
  }
  function flash(msg) {
    els.status.textContent = msg;
  }

  function pages() {
    return els.container.querySelectorAll(".pageWrap");
  }

  function renderMarkers() {
    document.querySelectorAll(".bookmark-marker").forEach((el) => el.remove());
    const ps = pages();
    items.forEach((b, idx) => {
      const wrap = ps[b.pageIndex];
      if (!wrap) return;
      const m = document.createElement("div");
      m.className = "bookmark-marker";
      m.title = I18n.t("bookmark.marker_title", { index: idx + 1 });
      m.style.top = b.y * 100 + "%";
      m.textContent = String(idx + 1);
      m.addEventListener("mousedown", (e) => e.stopPropagation());
      m.addEventListener("click", (e) => {
        e.stopPropagation();
        remove(idx);
      });
      wrap.appendChild(m);
    });
    updateBadge();
  }

  // 現在位置を { pageIndex, y } で返す（選択範囲があればその中央、なければビューポート上1/4）
  function currentLocation() {
    const ps = pages();
    if (!ps.length) return null;
    const activeSelection =
      typeof PdfSelection !== "undefined" && PdfSelection.current();
    if (activeSelection && activeSelection.rect) {
      const centerY =
        activeSelection.rect.top +
        (activeSelection.rect.bottom - activeSelection.rect.top) / 2;
      for (let i = 0; i < ps.length; i++) {
        const wr = ps[i].getBoundingClientRect();
        if (wr.top <= centerY && wr.bottom >= centerY) {
          return {
            pageIndex: i,
            y: Math.max(0, Math.min(1, (centerY - wr.top) / wr.height)),
          };
        }
      }
    }
    const sel = window.getSelection();
    if (sel && sel.rangeCount && sel.toString().trim()) {
      const node = sel.anchorNode;
      const elNode = node && (node.nodeType === 1 ? node : node.parentElement);
      const wrap = elNode && elNode.closest(".pageWrap");
      if (wrap) {
        const r = sel.getRangeAt(0).getBoundingClientRect();
        const wr = wrap.getBoundingClientRect();
        return {
          pageIndex: [...ps].indexOf(wrap),
          y: Math.max(0, Math.min(1, (r.top + r.height / 2 - wr.top) / wr.height)),
        };
      }
    }
    const paneRect = els.pdfPane.getBoundingClientRect();
    const targetY = paneRect.top + paneRect.height * 0.25; // 「いま読んでる行」の感覚に近い位置
    for (let i = 0; i < ps.length; i++) {
      const r = ps[i].getBoundingClientRect();
      if (r.top <= targetY && r.bottom >= targetY) {
        return {
          pageIndex: i,
          y: Math.max(0, Math.min(1, (targetY - r.top) / r.height)),
        };
      }
    }
    // 全ページが上 or 下: 最も近いページの端に
    let best = 0;
    let bestDist = Infinity;
    ps.forEach((p, i) => {
      const r = p.getBoundingClientRect();
      const d = Math.min(Math.abs(r.top - targetY), Math.abs(r.bottom - targetY));
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    const r = ps[best].getBoundingClientRect();
    return { pageIndex: best, y: r.top > targetY ? 0 : 1 };
  }

  function toggle() {
    if (!pdfDoc) {
      flash(I18n.t("bookmark.need_pdf"));
      return;
    }
    const loc = currentLocation();
    if (!loc) return;
    const i = items.findIndex(
      (b) => b.pageIndex === loc.pageIndex && Math.abs(b.y - loc.y) < NEAR
    );
    if (i >= 0) {
      items.splice(i, 1);
      flash("");
    } else {
      items.push({ ...loc, t: Date.now() });
      items.sort(cmp);
      flash("");
    }
    persist();
    renderMarkers();
  }

  function remove(idx) {
    items.splice(idx, 1);
    persist();
    renderMarkers();
    flash(I18n.t("bookmark.deleted", { count: items.length }));
  }

  async function clear() {
    if (!items.length) return;
    if (!(await appConfirm(I18n.t("bookmark.confirm_clear", { count: items.length })))) return;
    items = [];
    persist();
    renderMarkers();
    flash(I18n.t("bookmark.cleared"));
  }

  function jumpTo(idx) {
    const b = items[idx];
    if (!b) return;
    const wrap = pages()[b.pageIndex];
    if (!wrap) return;
    const wr = wrap.getBoundingClientRect();
    const pr = els.pdfPane.getBoundingClientRect();
    const delta = wr.top - pr.top + wr.height * b.y - pr.height * 0.25;
    els.pdfPane.scrollTop += delta;
    // ジャンプ先のマーカーを一瞬光らせる（renderMarkers後でも生きるよう DOM 再取得）
    requestAnimationFrame(() => {
      document
        .querySelectorAll(".bookmark-marker.flash")
        .forEach((el) => el.classList.remove("flash"));
      const m = document.querySelectorAll(".bookmark-marker")[idx];
      if (m) {
        m.classList.add("flash");
        setTimeout(() => m.classList.remove("flash"), 1200);
      }
    });
    flash(I18n.t("bookmark.jumped", { index: idx + 1, total: items.length }));
  }

  function next() {
    if (!items.length) return flash(I18n.t("bookmark.none"));
    const loc = currentLocation();
    let i = items.findIndex(
      (b) =>
        b.pageIndex > loc.pageIndex ||
        (b.pageIndex === loc.pageIndex && b.y > loc.y + 0.005)
    );
    if (i < 0) i = 0; // 末尾を超えたら巡回
    jumpTo(i);
  }

  function prev() {
    if (!items.length) return flash(I18n.t("bookmark.none"));
    const loc = currentLocation();
    let i = -1;
    for (let k = items.length - 1; k >= 0; k--) {
      const b = items[k];
      if (
        b.pageIndex < loc.pageIndex ||
        (b.pageIndex === loc.pageIndex && b.y < loc.y - 0.005)
      ) {
        i = k;
        break;
      }
    }
    if (i < 0) i = items.length - 1;
    jumpTo(i);
  }

  // ガイド矢印: しおり挿入位置を示す（マーカーと同じ形で薄く表示）
  const guide = document.createElement("div");
  guide.className = "bookmark-guide";
  guide.textContent = "+";
  guide.hidden = true;

  function showGuide() {
    if (!pdfDoc) return;
    const loc = currentLocation();
    if (!loc) return;
    const wrap = pages()[loc.pageIndex];
    if (!wrap) return;
    guide.style.top = loc.y * 100 + "%";
    guide.hidden = false;
    if (guide.parentNode !== wrap) wrap.appendChild(guide);
  }
  function hideGuide() { guide.hidden = true; }

  // ボタン: クリックでトグル、Shift+クリックで全削除
  if (btn) {
    btn.addEventListener("click", (e) => {
      hideGuide();
      if (e.shiftKey) clear();
      else toggle();
    });
    btn.addEventListener("pointerenter", showGuide);
    btn.addEventListener("pointerleave", hideGuide);
  }

  // 前/次ナビボタン
  const prevBtn = document.getElementById("bookmarkPrev");
  const nextBtn = document.getElementById("bookmarkNext");
  if (prevBtn) prevBtn.addEventListener("click", () => prev());
  if (nextBtn) nextBtn.addEventListener("click", () => next());

  // ショートカット。入力欄にフォーカス中は誤爆を避ける。
  function isEditing(t) {
    return (
      t &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)
    );
  }
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "d") {
      if (isEditing(e.target)) return;
      e.preventDefault();
      toggle();
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "j") {
      if (isEditing(e.target)) return;
      e.preventDefault();
      next();
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "k") {
      if (isEditing(e.target)) return;
      e.preventDefault();
      prev();
    } else if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowRight") {
      if (isEditing(e.target)) return;
      e.preventDefault();
      next();
    } else if (e.shiftKey && !e.metaKey && !e.ctrlKey && e.key === "ArrowLeft") {
      if (isEditing(e.target)) return;
      e.preventDefault();
      prev();
    }
  });

  updateBadge();
  document.addEventListener("i18n-applied", updateBadge);
  return { load, renderMarkers, toggle, next, prev, clear };
})();

/* ---------- ページ内検索（⌘F） ---------- */
// pdf.js の textLayer span にインラインで <mark> を埋め込む方式。
// span のレイアウト位置は変えないので選択動作と表示は保たれる。
const Finder = (() => {
  const bar = document.getElementById("findBar");
  const input = document.getElementById("findInput");
  const countEl = document.getElementById("findCount");
  const prevBtn = document.getElementById("findPrev");
  const nextBtn = document.getElementById("findNext");
  const closeBtn = document.getElementById("findClose");
  if (!bar || !input) return { open() {}, close() {}, refresh() {} };

  let hits = []; // [mark, ...]
  let cur = -1;

  function isOpen() {
    return !bar.hidden;
  }
  function open() {
    bar.hidden = false;
    input.focus();
    input.select();
    if (input.value) search(input.value);
  }
  function close() {
    bar.hidden = true;
    clearHits();
    cur = -1;
    countEl.textContent = "0 / 0";
  }
  function clearHits() {
    // <mark> を外して textNode を span 直下に戻す
    document
      .querySelectorAll(".pageWrap .textLayer mark.search-hit")
      .forEach((m) => {
        const p = m.parentNode;
        if (!p) return;
        while (m.firstChild) p.insertBefore(m.firstChild, m);
        p.removeChild(m);
        p.normalize();
      });
    hits = [];
  }
  function search(q) {
    clearHits();
    cur = -1;
    if (!q || !pdfDoc) {
      countEl.textContent = "0 / 0";
      return;
    }
    const needle = q.toLowerCase();
    const pages = els.container.querySelectorAll(".pageWrap");
    pages.forEach((wrap) => {
      const tl = wrap.querySelector(".textLayer");
      if (!tl) return;
      tl.querySelectorAll("span").forEach((span) => {
        const text = span.textContent;
        if (!text) return;
        const lo = text.toLowerCase();
        const ranges = [];
        let pos = 0;
        for (;;) {
          const i = lo.indexOf(needle, pos);
          if (i < 0) break;
          ranges.push([i, i + needle.length]);
          pos = i + needle.length;
        }
        if (!ranges.length) return;
        // 子要素が複雑な span は扱わない（pdf.js は通常 1 textNode）
        if (span.children.length) return;
        const frag = document.createDocumentFragment();
        let last = 0;
        for (const [a, b] of ranges) {
          if (a > last) frag.appendChild(document.createTextNode(text.slice(last, a)));
          const m = document.createElement("mark");
          m.className = "search-hit";
          m.textContent = text.slice(a, b);
          frag.appendChild(m);
          hits.push(m);
          last = b;
        }
        if (last < text.length)
          frag.appendChild(document.createTextNode(text.slice(last)));
        span.textContent = "";
        span.appendChild(frag);
      });
    });
    if (hits.length) {
      cur = 0;
      focusCurrent(true);
    } else {
      countEl.textContent = "0 / 0";
    }
  }
  function focusCurrent(scroll) {
    hits.forEach((m, i) => m.classList.toggle("current", i === cur));
    countEl.textContent = hits.length ? `${cur + 1} / ${hits.length}` : "0 / 0";
    if (scroll && cur >= 0) {
      const r = hits[cur].getBoundingClientRect();
      const pr = els.pdfPane.getBoundingClientRect();
      const delta = r.top - pr.top + r.height / 2 - pr.height / 3;
      els.pdfPane.scrollTop += delta;
    }
  }
  function next() {
    if (!hits.length) return;
    cur = (cur + 1) % hits.length;
    focusCurrent(true);
  }
  function prev() {
    if (!hits.length) return;
    cur = (cur - 1 + hits.length) % hits.length;
    focusCurrent(true);
  }
  // PDF差替・ズーム後に呼ぶ: 開いていれば再ハイライト
  function refresh() {
    if (isOpen() && input.value) {
      // hits は古い DOM を参照しているので捨てて再走査。
      hits = [];
      search(input.value);
    }
  }

  // 入力中の検索は軽くデバウンス（大きなPDFで全span走査するため）
  let debounce = null;
  input.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => search(input.value), 100);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) prev();
      else next();
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  });
  prevBtn.onclick = prev;
  nextBtn.onclick = next;
  closeBtn.onclick = close;

  // ⌘F / Ctrl+F でオープン（テキストエリア中でもPDF検索を優先）
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      open();
    }
  });

  return { open, close, refresh };
})();

/* ---------- 参考文献リンク ---------- */
const References = (() => {
  const NUM_RE = /^\[(\d+(?:[,;\s–\-]+\d+)*)\]$/;
  const AUTH_RE = /^\[([A-Z][^\]]{0,80}?\d{2,4}[a-z]?)\]$/;

  function scan() {
    document.querySelectorAll(".cite-link").forEach(el => {
      el.classList.remove("cite-link");
      delete el.dataset.citeKey;
    });
    const pages = els.container.querySelectorAll(".pageWrap");
    pages.forEach(wrap => {
      const tl = wrap.querySelector(".textLayer");
      if (!tl) return;
      tl.querySelectorAll("span").forEach(span => {
        const text = (span.textContent || "").trim();
        if (!text.startsWith("[") || !text.endsWith("]")) return;
        const mn = NUM_RE.exec(text);
        const ma = AUTH_RE.exec(text);
        if (!mn && !ma) return;
        span.classList.add("cite-link");
        span.dataset.citeKey = (mn ? mn[1] : ma[1]);
      });
    });
  }

  function jumpToRef(key) {
    const pages = [...els.container.querySelectorAll(".pageWrap")];
    const end = pages.slice(Math.max(0, pages.length - 5));
    const isNum = /^\d+(?:[,;\s–\-]+\d+)*$/.test(key);
    const firstNum = isNum ? key.replace(/[,;\s–\-]+.*/, "").trim() : "";
    const authorPart = isNum ? "" : key.replace(/\d+[a-z]?$/, "").trim();

    for (const page of end) {
      const tl = page.querySelector(".textLayer");
      if (!tl) continue;
      for (const span of tl.querySelectorAll("span")) {
        const t = span.textContent || "";
        if (isNum) {
          if (t.includes(`[${firstNum}]`) || t.match(new RegExp(`^\\s*${firstNum}[.\\s)]`))) {
            scrollToSpan(span);
            return true;
          }
        } else {
          if (authorPart && t.includes(authorPart)) {
            scrollToSpan(span);
            return true;
          }
        }
      }
    }
    return false;
  }

  function scrollToSpan(span) {
    const pr = els.pdfPane.getBoundingClientRect();
    const sr = span.getBoundingClientRect();
    els.pdfPane.scrollTop += sr.top - pr.top - pr.height * 0.3;
    document.querySelectorAll(".ref-flash").forEach(el => el.classList.remove("ref-flash"));
    span.classList.add("ref-flash");
    setTimeout(() => span.classList.remove("ref-flash"), 2500);
  }

  function searchScholar(key) {
    const pages = [...els.container.querySelectorAll(".pageWrap")];
    const end = pages.slice(Math.max(0, pages.length - 5));
    const isNum = /^\d+(?:[,;\s–\-]+\d+)*$/.test(key);
    const firstNum = isNum ? key.replace(/[,;\s–\-]+.*/, "").trim() : "";
    const authorPart = isNum ? "" : key.replace(/\d+[a-z]?$/, "").trim();
    let refText = "";
    for (const page of end) {
      const items = page._textItems || [];
      for (let i = 0; i < items.length; i++) {
        const t = items[i].str || "";
        const match = isNum
          ? (t.includes(`[${firstNum}]`) || t.match(new RegExp(`^\\s*${firstNum}[.\\s)]`)))
          : (authorPart && t.includes(authorPart));
        if (match) {
          refText = items.slice(i, i + 8).map(it => it.str).join(" ").trim();
          break;
        }
      }
      if (refText) break;
    }
    const query = refText
      ? refText.replace(/^\[?\d+\]?\s*/, "").slice(0, 200)
      : key;
    window.open("https://scholar.google.com/scholar?q=" + encodeURIComponent(query), "_blank");
  }

  els.pdfPane.addEventListener("click", (e) => {
    const span = e.target.closest(".cite-link");
    if (!span) return;
    const key = span.dataset.citeKey;
    if (!key) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      searchScholar(key);
    } else {
      if (!jumpToRef(key)) {
        searchScholar(key);
      }
    }
  });

  return { scan };
})();

/* ---------- メモ（論文ごとの自分用まとめ） ---------- */
async function sha256Id(buf) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/* ---------- Markdown リスト編集支援（textarea 用） ----------
 * - Enter: リスト行なら同じレベルでマーカーを継続（番号付きは+1）。
 *          本文が空のリスト項目で Enter を押すと 1 段だけ左へ（最上位なら解除）。
 * - Tab / Shift+Tab: 行(複数選択可)を右/左にインデント。
 * IME 変換確定の Enter は無視する。
 */
const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/;
const LIST_INDENT = "  "; // 2スペース = 1レベル

function fireInput(ta) {
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

function lineRegion(v, s, e) {
  const start = v.lastIndexOf("\n", s - 1) + 1;
  const probe = e > s ? e - 1 : e; // 末尾が行頭(改行直後)の空行を巻き込まない
  let end = v.indexOf("\n", probe);
  if (end === -1) end = v.length;
  return { start, end };
}

function indentSelection(ta) {
  const v = ta.value;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const { start, end } = lineRegion(v, s, e);
  const lines = v.slice(start, end).split("\n");
  const out = lines.map((l) => LIST_INDENT + l).join("\n");
  ta.value = v.slice(0, start) + out + v.slice(end);
  const w = LIST_INDENT.length;
  ta.setSelectionRange(s + w, e + w * lines.length);
  fireInput(ta);
}

function outdentSelection(ta) {
  const v = ta.value;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const { start, end } = lineRegion(v, s, e);
  const lines = v.slice(start, end).split("\n");
  let firstCut = 0, totalCut = 0;
  const out = lines
    .map((l, i) => {
      let n = 0;
      if (l.startsWith(LIST_INDENT)) n = LIST_INDENT.length;
      else if (l.startsWith("\t")) n = 1;
      else { const m = /^ +/.exec(l); if (m) n = Math.min(m[0].length, LIST_INDENT.length); }
      if (i === 0) firstCut = n;
      totalCut += n;
      return l.slice(n);
    })
    .join("\n");
  ta.value = v.slice(0, start) + out + v.slice(end);
  const newS = Math.max(start, s - firstCut);
  ta.setSelectionRange(newS, Math.max(newS, e - totalCut));
  fireInput(ta);
}

function handleListEnter(ta, ev) {
  const v = ta.value, s = ta.selectionStart;
  if (s !== ta.selectionEnd) return; // 範囲選択中は通常改行
  const ls = v.lastIndexOf("\n", s - 1) + 1;
  let le = v.indexOf("\n", s);
  if (le === -1) le = v.length;
  const m = LIST_RE.exec(v.slice(ls, le));
  if (!m) return;
  const [, indent, marker, space, checkbox, content] = m;
  ev.preventDefault();

  // 本文が空 → 左へ1段ずらす（最上位ならマーカー解除）
  if (content.trim() === "") {
    let line;
    if (indent.length >= LIST_INDENT.length)
      line = indent.slice(LIST_INDENT.length) + marker + space + (checkbox ? "[ ] " : "");
    else if (indent.length > 0)
      line = marker + space + (checkbox ? "[ ] " : "");
    else line = "";
    ta.value = v.slice(0, ls) + line + v.slice(le);
    const c = ls + line.length;
    ta.setSelectionRange(c, c);
    fireInput(ta);
    return;
  }

  // 本文あり → 同レベルでマーカー継続（番号付きはインクリメント）
  let next = marker;
  const num = /^(\d+)([.)])$/.exec(marker);
  if (num) next = parseInt(num[1], 10) + 1 + num[2];
  const ins = "\n" + indent + next + space + (checkbox ? "[ ] " : "");
  ta.setSelectionRange(s, s);
  if (!document.execCommand("insertText", false, ins)) {
    ta.value = v.slice(0, s) + ins + v.slice(s);
    const c = s + ins.length;
    ta.setSelectionRange(c, c);
    fireInput(ta);
  }
}

// execCommand("insertText") で置換すると undo 履歴が保たれる。失敗時は value 直接書き換え。
function replaceRange(ta, start, end, text) {
  ta.setSelectionRange(start, end);
  if (!document.execCommand("insertText", false, text)) {
    const v = ta.value;
    ta.value = v.slice(0, start) + text + v.slice(end);
    fireInput(ta);
  }
}

// ⌘/Ctrl+B: 選択を **太字** で囲む / 既に囲まれていれば外す。未選択なら **** を挿入して中へ。
const BOLD = "**";
function toggleBold(ta) {
  const v = ta.value;
  const s = ta.selectionStart, e = ta.selectionEnd;
  if (s === e) {
    replaceRange(ta, s, s, BOLD + BOLD);
    ta.setSelectionRange(s + 2, s + 2);
    return;
  }
  const sel = v.slice(s, e);
  if (sel.length >= 4 && sel.startsWith(BOLD) && sel.endsWith(BOLD)) {
    const inner = sel.slice(2, -2); // 選択ごと太字 → 中身だけに
    replaceRange(ta, s, e, inner);
    ta.setSelectionRange(s, s + inner.length);
  } else if (v.slice(s - 2, s) === BOLD && v.slice(e, e + 2) === BOLD) {
    replaceRange(ta, s - 2, e + 2, sel); // 選択の外側に ** → 外す
    ta.setSelectionRange(s - 2, s - 2 + sel.length);
  } else {
    replaceRange(ta, s, e, BOLD + sel + BOLD); // 太字化
    ta.setSelectionRange(s + 2, e + 2);
  }
}

// ⌘/Ctrl+Shift+H: 行頭に "## " を付ける / 既に付いていれば外す（他レベルの見出しは ## に統一）。
const HEADING_RE = /^(#{1,6})\s+/;
const H2 = "## ";
function toggleHeading(ta) {
  const v = ta.value;
  const s = ta.selectionStart, e = ta.selectionEnd;
  const { start, end } = lineRegion(v, s, e);
  const lines = v.slice(start, end).split("\n");
  const off = lines[0].startsWith(H2); // 先頭行が ## なら全行で解除、でなければ ## に揃える
  let dFirst = 0, dTotal = 0;
  const out = lines
    .map((l, i) => {
      const m = HEADING_RE.exec(l);
      const nl = off
        ? (m ? l.slice(m[0].length) : l)
        : (m ? H2 + l.slice(m[0].length) : H2 + l);
      const d = nl.length - l.length;
      if (i === 0) dFirst = d;
      dTotal += d;
      return nl;
    })
    .join("\n");
  replaceRange(ta, start, end, out);
  const ns = Math.max(start, s + dFirst);
  ta.setSelectionRange(ns, Math.max(ns, e + dTotal));
}

function attachListEditing(ta) {
  ta.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return; // IME 変換中
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.shiftKey && e.key.toLowerCase() === "h") {
      e.preventDefault();
      toggleHeading(ta);
    } else if (e.key === "Tab") {
      e.preventDefault();
      e.shiftKey ? outdentSelection(ta) : indentSelection(ta);
    } else if (e.key === "Enter" && !e.shiftKey) {
      handleListEnter(ta, e);
    }
  });
}

/* ---------- CodeMirror（メモ本文のリッチ編集）用のトグル ---------- */
// ⌘/Ctrl+B 相当: 選択を **太字** で囲む / 既に囲まれていれば外す。未選択なら **** を挿入。
function cmToggleBold(cm) {
  if (cm.somethingSelected()) {
    const sel = cm.getSelection();
    if (sel.length >= 4 && sel.startsWith(BOLD) && sel.endsWith(BOLD)) {
      cm.replaceSelection(sel.slice(2, -2), "around");
    } else {
      cm.replaceSelection(BOLD + sel + BOLD, "around");
    }
  } else {
    const c = cm.getCursor();
    cm.replaceRange(BOLD + BOLD, c);
    cm.setCursor({ line: c.line, ch: c.ch + 2 });
  }
}
// ⌘/Ctrl+Shift+H 相当: 選択行頭に "## " を付ける / 既にあれば外す（他レベルは ## に統一）。
function cmToggleHeading(cm) {
  const from = cm.getCursor("from"), to = cm.getCursor("to");
  const off = H2_RE.test(cm.getLine(from.line)); // 先頭行が ## なら全行で解除
  for (let l = from.line; l <= to.line; l++) {
    const text = cm.getLine(l);
    const m = HEADING_RE.exec(text);
    const nl = off
      ? (m ? text.slice(m[0].length) : text)
      : (m ? H2 + text.slice(m[0].length) : H2 + text);
    if (nl !== text)
      cm.replaceRange(nl, { line: l, ch: 0 }, { line: l, ch: text.length });
  }
}
const H2_RE = /^##\s/;

const Memo = (() => {
  const $ = (id) => document.getElementById(id);
  const panel = $("memoPanel");
  const toggle = $("memoToggle");
  const titleEl = $("memoTitle");
  const bodyEl = $("memoBody");
  const previewEl = $("memoPreview");
  const previewBtn = $("memoPreviewBtn");
  const statusEl = $("memoStatus");

  if (!panel || !toggle || !titleEl || !bodyEl) {
    console.warn("[memo] UI要素が見つからないためメモ機能を無効化（ハードリロード推奨）");
    return { openForPdf() {}, openExisting() {}, setOpen() {}, async flush() { return true; } };
  }

  const emit = (name, detail) =>
    document.dispatchEvent(new CustomEvent(name, { detail }));

  let cur = null; // {id, title, pdf}
  let dirty = false;
  let dirtyVersion = 0;
  let saveTimer = null;
  let loadingSeq = 0;
  let saving = null;
  let preview = false;
  let cm = null;

  // 本文の読み書きは cm 経由（CM 不使用時は textarea）。以降この2つだけを使う。
  const getBody = () => (cm ? cm.getValue() : bodyEl.value);
  const setBody = (v) => {
    if (cm) cm.setValue(v || "");
    else bodyEl.value = v || "";
  };
  const refreshCM = () => {
    if (cm) requestAnimationFrame(() => cm.refresh());
  };

  const stripExt = (n) => (n || "").replace(/\.pdf$/i, "");
  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function setOpen(open) {
    panel.classList.toggle("open", open);
    toggle.classList.toggle("active", open);
    toggle.setAttribute("aria-expanded", String(open));
    localStorage.setItem("memoOpen", open ? "1" : "0");
    if (open) refreshCM(); // 非表示中に生成/更新された CM は表示時に測り直す
  }
  const setStatus = (t) => (statusEl.textContent = t);
  function setEditable(on) {
    titleEl.disabled = bodyEl.disabled = !on;
    if (cm) {
      cm.setOption("readOnly", on ? false : "nocursor");
      cm.getWrapperElement().classList.toggle("cm-readonly", !on);
    }
    const saveBtn = $("memoSaveBtn"); if (saveBtn) saveBtn.disabled = !on;
    $("memoDeleteBtn").disabled = !on;
  }

  function load(note) {
    cur = { id: note.id, title: note.title || "", pdf: note.pdf || "" };
    titleEl.value = cur.title;
    setBody(note.body || "");
    dirty = false;
    dirtyVersion++;
    syncDirtyIndicator();
    setEditable(true);
    refreshCM();
    if (preview) renderPreview();
    setStatus(note.updated ? I18n.t("memo.saved", { date: fmtDate(note.updated) }) : I18n.t("memo.new_memo"));
    emit("memo-opened", { id: cur.id });
  }
  function blank(id, pdfName) {
    cur = { id, title: stripExt(pdfName), pdf: pdfName };
    titleEl.value = cur.title;
    setBody("");
    dirty = false;
    dirtyVersion++;
    syncDirtyIndicator();
    setEditable(true);
    refreshCM();
    if (preview) renderPreview();
    setStatus(I18n.t("memo.new_memo"));
    emit("memo-opened", { id: cur.id });
  }

  async function openForPdf(id, pdfName) {
    if (!(await flush())) return;
    const seq = ++loadingSeq;
    try {
      const r = await fetch("/api/notes/" + id);
      if (seq !== loadingSeq) return;
      if (r.ok) {
        load(await r.json());
      } else {
        blank(id, pdfName);
        dirty = true;
        await save();
      }
    } catch {
      if (seq === loadingSeq) blank(id, pdfName);
    }
  }
  async function openExisting(id) {
    if (!(await flush())) return;
    const seq = ++loadingSeq;
    setOpen(true);
    try {
      const r = await fetch("/api/notes/" + id);
      if (seq !== loadingSeq) return;
      if (r.ok) load(await r.json());
    } catch {}
  }

  function syncDirtyIndicator() {
    toggle.classList.toggle("dirty", dirty);
  }
  function markDirty() {
    if (!cur) return;
    dirty = true;
    dirtyVersion++;
    syncDirtyIndicator();
    setStatus(I18n.t("memo.editing"));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 1200);
    if (preview) renderPreview();
  }
  async function save() {
    if (saving) return saving;
    if (!cur || !dirty) return;
    clearTimeout(saveTimer);
    setStatus(I18n.t("memo.saving"));
    const id = cur.id;
    const pdf = cur.pdf || null;
    const payload = {
      title: titleEl.value.trim() || "Untitled",
      body: getBody(),
      pdf,
    };
    const version = dirtyVersion;
    saving = (async () => {
      try {
        const r = await fetch("/api/notes/" + id, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const d = await r.json();
        if (cur && cur.id === id && dirtyVersion === version) {
          cur.title = d.title;
          dirty = false;
          syncDirtyIndicator();
          setStatus(I18n.t("memo.saved", { date: fmtDate(d.updated) }));
        }
        emit("memos-changed");
      } catch (e) {
        setStatus(I18n.t("memo.save_failed", { msg: e.message }));
      } finally {
        saving = null;
      }
    })();
    return saving;
  }

  async function flush() {
    clearTimeout(saveTimer);
    if (saving) await saving;
    if (dirty) await save();
    return !dirty;
  }

  function renderPreview() {
    previewEl.innerHTML = renderMarkdown(
      getBody() || I18n.t("memo.empty_preview")
    );
  }
  function setPreview(on) {
    preview = on;
    localStorage.setItem("memoPreview", on ? "1" : "0");
    if (cm) cm.getWrapperElement().style.display = on ? "none" : "";
    else bodyEl.hidden = on;
    previewEl.hidden = !on;
    previewBtn.textContent = on ? I18n.t("memo.edit_back") : I18n.t("memo.preview");
    if (on) renderPreview();
    else refreshCM();
  }
  toggle.onclick = () => setOpen(!panel.classList.contains("open"));
  $("memoClose").onclick = () => setOpen(false);
  titleEl.addEventListener("input", markDirty);
  // メモ本文: CodeMirror があればリッチ編集、無ければ従来の textarea。
  if (window.CodeMirror) {
    cm = CodeMirror.fromTextArea(bodyEl, {
      mode: { name: "markdown", fencedCodeBlockHighlighting: false },
      lineWrapping: true,
      indentUnit: 2,
      tabSize: 2,
      indentWithTabs: false,
      placeholder: bodyEl.placeholder,
      extraKeys: {
        Enter: "newlineAndIndentContinueMarkdownList",
        Tab: (c) => c.execCommand("indentMore"),
        "Shift-Tab": (c) => c.execCommand("indentLess"),
        "Shift-Cmd-H": cmToggleHeading,
        "Shift-Ctrl-H": cmToggleHeading,
      },
    });
    cm.on("change", markDirty);
    // CodeMirror が差し込む入力欄に読み上げ名を付ける（言語切替も data-i18n-aria で追従）
    const cmInput = cm.getInputField();
    cmInput.dataset.i18nAria = "memo.body_aria";
    I18n.ready.then(() => cmInput.setAttribute("aria-label", I18n.t("memo.body_aria")));
  } else {
    bodyEl.addEventListener("input", markDirty);
    attachListEditing(bodyEl);
  }
  const memoSaveBtn = $("memoSaveBtn"); if (memoSaveBtn) memoSaveBtn.onclick = save;
  previewBtn.onclick = () => setPreview(!preview);

  const exportBtn = $("memoExportBtn");
  if (exportBtn) {
    const exportDialog = document.getElementById("exportDialog");
    const exportPreview = document.getElementById("exportPreview");
    const exportClose = document.getElementById("exportClose");
    const exportPrint = document.getElementById("exportPrint");

    let origTitle = "";

    function openExport() {
      if (!cur || !exportDialog) return;
      const title = titleEl.value.trim() || I18n.t("memo.export_label");
      const body = getBody();
      const html = renderMarkdown(body || I18n.t("memo.empty_export"));
      const esc = title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      exportPreview.innerHTML = `<h1>${esc}</h1>${html}`;
      origTitle = document.title;
      document.title = title + I18n.t("memo.title_suffix");
      exportDialog.showModal();
    }

    function closeExport() {
      exportDialog.close();
      document.title = origTitle || "Naruhodo";
    }

    exportBtn.onclick = openExport;
    if (exportClose) exportClose.onclick = closeExport;
    if (exportDialog) exportDialog.addEventListener("click", (e) => {
      if (e.target === exportDialog) closeExport();
    });
    if (exportPrint) exportPrint.onclick = () => window.print();
  }

  $("memoDeleteBtn").onclick = async () => {
    if (!cur || !(await appConfirm(I18n.t("memo.confirm_delete")))) return;
    await fetch("/api/notes/" + cur.id, { method: "DELETE" });
    cur = null;
    titleEl.value = "";
    setBody("");
    setEditable(false);
    setStatus(I18n.t("memo.deleted"));
    emit("memos-changed");
  };
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (!panel.classList.contains("open")) setOpen(true);
      save();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      setOpen(!panel.classList.contains("open"));
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "j") {
      e.preventDefault();
      if (!panel.classList.contains("open")) setOpen(true);
      if (cm) cm.focus();
      else bodyEl.focus();
    }
  });

  // 高さドラッグ
  let dh = false;
  $("memoDrag").addEventListener("mousedown", () => {
    dh = true;
    document.body.style.userSelect = "none";
  });
  document.addEventListener("mousemove", (e) => {
    if (!dh) return;
    const h = Math.min(
      Math.max(window.innerHeight - e.clientY, 140),
      window.innerHeight * 0.7
    );
    // 親（#main）に置き、PDF 右下のフィットボタンもメモの上へ逃がせるようにする
    panel.parentElement.style.setProperty("--memo-h", h + "px");
  });
  document.addEventListener("mouseup", () => {
    if (!dh) return;
    dh = false;
    document.body.style.userSelect = "";
    localStorage.setItem(
      "memoH",
      getComputedStyle(panel).getPropertyValue("--memo-h").trim()
    );
  });

  const savedH = localStorage.getItem("memoH");
  if (savedH) panel.parentElement.style.setProperty("--memo-h", savedH);
  setEditable(false);
  if (localStorage.getItem("memoPreview") === "1") setPreview(true);
  if (localStorage.getItem("memoOpen") === "1") setOpen(true);

  function appendText(text) {
    if (!cur) return;
    if (!panel.classList.contains("open")) setOpen(true);
    if (preview) setPreview(false);
    const quote = "\n\n> " + text.replace(/\n/g, "\n> ") + "\n\n";
    if (cm) {
      const last = cm.lastLine();
      const end = { line: last, ch: cm.getLine(last).length };
      cm.replaceRange(quote, end);
      cm.setCursor({ line: cm.lastLine(), ch: 0 });
      cm.focus();
    } else {
      bodyEl.value += quote;
      bodyEl.scrollTop = bodyEl.scrollHeight;
      bodyEl.focus();
    }
    markDirty();
  }

  return { openForPdf, openExisting, setOpen, flush, appendText };
})();

/* ---------- 左サイドバー: 読んだ論文の一覧（ChatGPT風） ---------- */
(() => {
  const $ = (id) => document.getElementById(id);
  const pane = $("listPane");
  const toggle = $("listToggle");
  const collapse = $("listCollapse");
  const searchEl = $("listSearch");
  const itemsEl = $("listItems");
  const countEl = $("listCount");
  if (!pane || !toggle || !itemsEl) return;

  let all = [];
  let activeId = null;

  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function setOpen(open) {
    pane.classList.toggle("collapsed", !open);
    toggle.classList.toggle("active", open);
    toggle.setAttribute("aria-expanded", String(open));
    localStorage.setItem("listOpen", open ? "1" : "0");
  }

  function render() {
    const q = searchEl.value.trim().toLowerCase();
    const list = q
      ? all.filter(
          (n) =>
            (n.title || "").toLowerCase().includes(q) ||
            (n.pdf || "").toLowerCase().includes(q)
        )
      : all;
    countEl.textContent = all.length ? `${list.length}/${all.length}` : "";
    itemsEl.innerHTML = "";
    if (!list.length) {
      itemsEl.innerHTML =
        '<li class="li-empty">' +
        (all.length ? I18n.t("list.no_match") : I18n.t("list.empty")) +
        "</li>";
      return;
    }
    for (const n of list) {
      const li = document.createElement("li");
      li.className = "li-item" + (n.id === activeId ? " active" : "");
      li.innerHTML =
        '<div class="li-main"><div class="li-title"></div>' +
        '<div class="li-sub"></div></div>' +
        '<button class="li-del">×</button>';
      li.querySelector(".li-title").textContent = n.title || I18n.t("list.untitled");
      const del = li.querySelector(".li-del");
      del.title = I18n.t("list.delete_title");
      del.setAttribute("aria-label", I18n.t("list.delete_aria", { title: n.title || I18n.t("list.untitled") }));
      // Tab でも一覧をたどれるように本体をフォーカス可能にし、矢印キーの位置と同期する
      const main = li.querySelector(".li-main");
      main.tabIndex = 0;
      main.setAttribute("role", "button");
      main.addEventListener("focus", () => {
        // マウスで押したときは枠を出さない（キーボード移動のときだけ同期）
        if (main.matches(":focus-visible")) setFocus([...itemsEl.querySelectorAll(".li-item")].indexOf(li));
      });
      li.querySelector(".li-sub").textContent =
        fmtDate(n.updated) + (n.pdf ? " · " + n.pdf : "");
      li.querySelector(".li-main").onclick = async () => {
        // PDFがキャッシュ済みなら openPdfBuffer→Memo.openForPdf が
        // メモも読み込む。未キャッシュ時だけメモ単体を表示
        // （ノートの二重読込・競合を避ける）。
        const ok = await loadPdfFromCache(n.id, n.pdf || n.title);
        if (!ok) {
          Memo.openExisting(n.id);
          els.status.textContent = I18n.t("list.pdf_not_cached");
        }
      };
      li.querySelector(".li-del").onclick = async (e) => {
        e.stopPropagation();
        if (!(await appConfirm(I18n.t("list.confirm_delete", { title: n.title })))) return;
        await fetch("/api/notes/" + n.id, { method: "DELETE" });
        if (n.id === activeId) {
          pdfDoc = null;
          currentPdfId = null;
          els.container.innerHTML = '<div id="dropHint"><img class="drop-icon" src="/icon-64.png" width="64" height="64" alt="" /><p>' + I18n.t("pdf.drop_hint") + '</p></div>';
          els.fileName.textContent = I18n.t("topbar.file_none");
          els.fileName.classList.add("muted");
          els.results.innerHTML = "";
          els.status.textContent = "";
          activeId = null;
        }
        await refresh();
      };
      itemsEl.appendChild(li);
    }
  }

  async function refresh() {
    try {
      const r = await fetch("/api/notes");
      all = r.ok ? await r.json() : [];
    } catch {
      all = [];
    }
    // 翻訳が来る前に描くと "list.empty" のようなキーが出るので待つ
    await I18n.ready;
    render();
  }

  let focusIdx = -1;

  function setFocus(idx) {
    const items = itemsEl.querySelectorAll(".li-item");
    items.forEach((li) => li.classList.remove("focused"));
    focusIdx = Math.max(-1, Math.min(idx, items.length - 1));
    if (focusIdx >= 0 && items[focusIdx]) {
      items[focusIdx].classList.add("focused");
      items[focusIdx].scrollIntoView({ block: "nearest" });
    }
  }

  function activateFocused() {
    const items = itemsEl.querySelectorAll(".li-item");
    if (focusIdx >= 0 && items[focusIdx]) {
      const main = items[focusIdx].querySelector(".li-main");
      if (main) main.click();
    }
  }

  pane.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setFocus(focusIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setFocus(focusIdx - 1);
    } else if ((e.key === "Enter" || (e.key === " " && e.target.classList.contains("li-main"))) &&
               focusIdx >= 0 && !e.target.closest("button")) {
      // 削除ボタン上の Enter は削除として扱う（論文を開かない）
      e.preventDefault();
      activateFocused();
      setOpen(false);
      els.pdfPane.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      els.pdfPane.focus();
    }
  });

  toggle.onclick = () => setOpen(pane.classList.contains("collapsed"));
  if (collapse) collapse.onclick = () => setOpen(false);
  searchEl.addEventListener("input", () => { focusIdx = -1; render(); });

  document.addEventListener("pointerdown", (e) => {
    if (pane.classList.contains("collapsed")) return;
    if (e.target.closest("#listPane, #listToggle")) return;
    setOpen(false);
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "m") {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      const opening = pane.classList.contains("collapsed");
      setOpen(opening);
      if (opening) {
        focusIdx = -1;
        setFocus(0);
        pane.setAttribute("tabindex", "-1");
        pane.focus();
      }
    }
  });

  document.addEventListener("memos-changed", refresh);
  document.addEventListener("memo-opened", (e) => {
    activeId = e.detail && e.detail.id;
    if (activeId && !all.some((n) => n.id === activeId)) refresh();
    else render();
  });

  setOpen(false); // 既定は閉じる（オーバーレイなので）
  refresh();
})();

/* ---------- ダークモード ---------- */
(() => {
  const chk = document.getElementById("settingsDarkMode");
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function show(dark) {
    document.documentElement.dataset.theme = dark ? "dark" : "";
    if (chk) chk.checked = dark;
  }
  function apply(dark) {
    show(dark);
    localStorage.setItem("darkMode", dark ? "1" : "0");
  }
  if (chk) chk.addEventListener("change", () => apply(chk.checked));
  // 設定画面で一度も切り替えていなければ、macOS / Windows の外観に合わせる
  const saved = localStorage.getItem("darkMode");
  if (saved === null) {
    show(!!(mq && mq.matches));
    if (mq) mq.addEventListener("change", (e) => {
      if (localStorage.getItem("darkMode") === null) show(e.matches);
    });
  } else {
    show(saved === "1");
  }

  // ダークモードでも PDF だけは反転せず元の色で表示する
  const pdfChk = document.getElementById("settingsPdfLight");
  function applyPdfLight(on) {
    if (on) document.documentElement.dataset.pdfLight = "1";
    else delete document.documentElement.dataset.pdfLight;
    if (pdfChk) pdfChk.checked = on;
  }
  if (pdfChk) pdfChk.addEventListener("change", () => {
    localStorage.setItem("pdfLight", pdfChk.checked ? "1" : "0");
    applyPdfLight(pdfChk.checked);
  });
  applyPdfLight(localStorage.getItem("pdfLight") === "1");
})();

/* ---------- レイアウト切替 ---------- */
(() => {
  const btn = document.getElementById("layoutBtn");
  const LAYOUTS = ["standard", "columns"];
  if (!btn) return;

  // A4縦 = 1:1.414, 16:9スライド = 1.778:1
  const RATIO = { columns: 1 / 1.414, standard: 16 / 9 };
  const RESIZER_W = 13; // memoResizer(5) + resizer(8)

  function calcWidths(layout) {
    const main = document.getElementById("main");
    if (!main) return null;
    const totalW = main.clientWidth;
    const totalH = main.clientHeight;
    const ratio = RATIO[layout] || RATIO.standard;
    const pdfW = Math.round(Math.min(totalH * ratio, totalW * 0.6));

    if (layout === "columns") {
      const sideTotal = totalW - pdfW - RESIZER_W;
      const memoW = Math.round(Math.max(200, Math.min(sideTotal * 0.48, 450)));
      const aiW = Math.max(180, sideTotal - memoW);
      return { memoW, aiW };
    } else {
      const aiW = Math.round(Math.max(280, Math.min(totalW - pdfW - 8, 520)));
      return { aiW };
    }
  }

  function apply(layout) {
    document.body.dataset.layout = layout;
    btn.title = layout === "standard" ? I18n.t("topbar.layout_to_columns") : I18n.t("topbar.layout_to_standard");
    btn.classList.toggle("active", layout === "columns");
    btn.setAttribute("aria-pressed", String(layout === "columns"));
    const panel = document.getElementById("memoPanel");
    const memoResizer = document.getElementById("memoResizer");

    if (layout === "columns") {
      if (panel && !panel.classList.contains("open")) panel.classList.add("open");
      if (memoResizer) memoResizer.hidden = false;
    } else {
      if (memoResizer) memoResizer.hidden = true;
    }

    const w = calcWidths(layout);
    if (!w) return;
    if (layout === "columns" && panel) {
      panel.style.setProperty("--memo-col-w", w.memoW + "px");
    }
    if (w.aiW) {
      els.sidePane.style.width = w.aiW + "px";
    }
  }

  async function load() {
    try {
      const r = await fetch("/api/layout");
      if (!r.ok) return;
      const { layout } = await r.json();
      if (layout && LAYOUTS.includes(layout)) apply(layout);
    } catch {}
  }

  function toggle() {
    const cur = document.body.dataset.layout || "standard";
    const next = cur === "standard" ? "columns" : "standard";
    apply(next);
    fetch("/api/layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout: next }),
    }).catch(() => {});
  }

  btn.onclick = toggle;

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === ".") {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      toggle();
    }
  });

  load();
})();

/* ---------- 設定ダイアログ ---------- */
(() => {
  const btn = document.getElementById("settingsBtn");
  const dialog = document.getElementById("settingsDialog");
  const closeBtn = document.getElementById("settingsClose");
  const saveBtn = document.getElementById("settingsSave");
  const statusEl = document.getElementById("settingsStatus");
  const providerSel = document.getElementById("settingsProvider");
  const keyInput = document.getElementById("settingsApiKey");
  const modelSelect = document.getElementById("settingsModelSelect");
  const modelInput = document.getElementById("settingsModel");
  const baseUrlLabel = document.getElementById("settingsBaseUrlLabel");
  const baseUrlInput = document.getElementById("settingsBaseUrl");
  const nativeLangSel = document.getElementById("settingsNativeLang");
  const uiLangSel = document.getElementById("settingsUiLang");
  const skipTransCheck = document.getElementById("settingsSkipTranslation");
  if (!dialog || !btn) return;

  const DEFAULTS = {
    gemini:    { model: "gemini-3.5-flash", base_url: "" },
    openai:    { model: "gpt-5.4-mini",           base_url: "https://api.openai.com" },
    anthropic: { model: "claude-sonnet-4-6", base_url: "" },
    codex:     { model: "gpt-5.6-sol",           base_url: "" },
    custom:    { model: "",                      base_url: "http://localhost:1234" },
  };
  const HELP = { gemini: "helpGemini", openai: "helpOpenai", anthropic: "helpAnthropic", codex: "helpCodex", custom: "helpCustom" };
  let providerModels = {};

  function populateModels(models, provider, currentModel) {
    modelSelect.innerHTML = "";
    if (!models.length) {
      const o = document.createElement("option");
      o.value = "__custom__";
      o.textContent = I18n.t("settings.models_hint");
      modelSelect.appendChild(o);
      modelInput.hidden = false;
      modelInput.value = currentModel || "";
      modelInput.placeholder = (DEFAULTS[provider] || {}).model || I18n.t("settings.model_id_placeholder");
      return;
    }
    for (const m of models) {
      const o = document.createElement("option");
      o.value = m;
      o.textContent = m;
      modelSelect.appendChild(o);
    }
    const customOpt = document.createElement("option");
    customOpt.value = "__custom__";
    customOpt.textContent = I18n.t("settings.model_custom");
    modelSelect.appendChild(customOpt);

    const isPreset = models.includes(currentModel);
    if (isPreset) {
      modelSelect.value = currentModel;
      modelInput.hidden = true;
      modelInput.value = "";
    } else if (currentModel) {
      modelSelect.value = "__custom__";
      modelInput.hidden = false;
      modelInput.value = currentModel;
    } else {
      modelSelect.value = models[0] || "__custom__";
      modelInput.hidden = modelSelect.value !== "__custom__";
    }
  }

  async function fetchModels(provider, currentModel) {
    const fallback = providerModels[provider] || [];
    populateModels(fallback, provider, currentModel);
    try {
      const body = {};
      const k = keyInput.value.trim();
      if (k) body.api_key = k;
      const b = baseUrlInput.value.trim();
      if (b) body.base_url = b;
      const r = await fetch("/api/provider-models/" + provider, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) return;
      const data = await r.json();
      if (data.models && data.models.length) {
        providerModels[provider] = data.models;
        populateModels(data.models, provider, currentModel);
      }
    } catch {}
  }

  /* ---- Codex: APIキーの代わりに ChatGPT サブスクの OAuth ログインを使う ---- */
  const codexRow = document.getElementById("codexLoginRow");
  const codexStatusEl = document.getElementById("codexLoginStatus");
  const codexLoginBtn = document.getElementById("codexLoginBtn");
  const codexLogoutBtn = document.getElementById("codexLogoutBtn");
  let codexPollTimer = null;

  function stopCodexPolling() {
    clearInterval(codexPollTimer);
    codexPollTimer = null;
  }

  function renderCodexStatus(s) {
    if (!codexStatusEl) return;
    if (!s.installed) {
      codexStatusEl.textContent = I18n.t("settings.codex_not_installed");
      codexLoginBtn.hidden = true;
      codexLogoutBtn.hidden = true;
    } else if (s.logged_in) {
      codexStatusEl.textContent = I18n.t("settings.codex_logged_in", { email: s.email || "ChatGPT", plan: s.plan || "-" });
      codexLoginBtn.hidden = true;
      codexLogoutBtn.hidden = false;
    } else {
      codexStatusEl.textContent = I18n.t("settings.codex_not_logged_in");
      codexLoginBtn.hidden = false;
      codexLogoutBtn.hidden = true;
    }
  }

  async function refreshCodexStatus() {
    if (!codexStatusEl) return null;
    codexStatusEl.textContent = I18n.t("settings.codex_checking");
    codexLoginBtn.hidden = true;
    codexLogoutBtn.hidden = true;
    try {
      const r = await fetch("/api/codex/status");
      if (!r.ok) throw new Error("HTTP " + r.status);
      const s = await r.json();
      renderCodexStatus(s);
      return s;
    } catch {
      codexStatusEl.textContent = I18n.t("settings.codex_status_failed");
      return null;
    }
  }

  if (codexLoginBtn) {
    codexLoginBtn.onclick = async () => {
      codexLoginBtn.disabled = true;
      codexStatusEl.textContent = I18n.t("settings.codex_login_waiting");
      try {
        const r = await fetch("/api/codex/login", { method: "POST" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        // サーバー側が既定ブラウザで認証ページを開く。完了までポーリング。
        stopCodexPolling();
        let tries = 0;
        codexPollTimer = setInterval(async () => {
          tries += 1;
          const s = await refreshCodexStatus();
          if ((s && s.logged_in) || tries > 60) {
            stopCodexPolling();
            if (s && s.logged_in) {
              fetchModels("codex", modelSelect.value === "__custom__" ? modelInput.value : modelSelect.value);
              if (typeof Ask !== "undefined" && Ask.checkStatus) Ask.checkStatus();
            }
          } else {
            codexStatusEl.textContent = I18n.t("settings.codex_login_waiting");
          }
        }, 2000);
      } catch {
        refreshCodexStatus();
      }
      codexLoginBtn.disabled = false;
    };
  }

  if (codexLogoutBtn) {
    codexLogoutBtn.onclick = async () => {
      codexLogoutBtn.disabled = true;
      try {
        const r = await fetch("/api/codex/logout", { method: "POST" });
        if (r.ok) renderCodexStatus(await r.json());
        if (typeof Ask !== "undefined" && Ask.checkStatus) Ask.checkStatus();
      } catch {}
      codexLogoutBtn.disabled = false;
    };
  }

  function updateUI(provider, currentModel) {
    const d = DEFAULTS[provider] || DEFAULTS.gemini;
    modelInput.placeholder = d.model || I18n.t("settings.model_name_placeholder");
    const showBaseUrl = provider === "openai" || provider === "custom";
    baseUrlLabel.hidden = !showBaseUrl;
    if (d.base_url) baseUrlInput.placeholder = d.base_url;
    const hint = document.getElementById("baseUrlHint");
    if (hint) {
      hint.hidden = provider !== "custom";
      hint.textContent = provider === "custom" ? I18n.t("settings.base_url_hint") : "";
    }
    const keyLabel = keyInput.closest("label");
    if (keyLabel) {
      keyLabel.hidden = provider === "codex";
      const req = provider !== "custom";
      keyInput.placeholder = req ? (keyInput.placeholder || I18n.t("settings.key_placeholder_unset")) : I18n.t("settings.key_not_required");
    }
    if (codexRow) {
      codexRow.hidden = provider !== "codex";
      if (provider === "codex") refreshCodexStatus();
      else stopCodexPolling();
    }
    for (const [k, id] of Object.entries(HELP)) {
      const el = document.getElementById(id);
      if (el) el.hidden = k !== provider;
    }
    fetchModels(provider, currentModel || "");
  }

  modelSelect.addEventListener("change", () => {
    modelInput.hidden = modelSelect.value !== "__custom__";
    if (modelSelect.value === "__custom__") modelInput.focus();
  });

  let keyDebounce = null;
  keyInput.addEventListener("input", () => {
    clearTimeout(keyDebounce);
    keyDebounce = setTimeout(() => {
      if (keyInput.value.trim().length > 10) {
        fetchModels(providerSel.value, modelSelect.value);
      }
    }, 600);
  });

  let serverProvider = "";
  let serverModel = "";
  let serverNativeLang = "ja";
  let serverUiLang = "ja";
  let serverSkipTranslation = false;

  async function load() {
    try {
      const r = await fetch("/api/settings");
      if (!r.ok) return;
      const s = await r.json();
      serverProvider = s.provider || "";
      serverModel = s.model || "";
      serverNativeLang = s.native_language || "ja";
      serverUiLang = s.ui_language || "ja";
      serverSkipTranslation = !!s.skip_translation;
      providerSel.value = s.provider || "codex";
      keyInput.value = "";
      keyInput.placeholder = s.key_set ? I18n.t("settings.key_placeholder_set") : I18n.t("settings.key_placeholder_unset");
      baseUrlInput.value = s.base_url || "";
      if (nativeLangSel) nativeLangSel.value = serverNativeLang;
      if (uiLangSel) uiLangSel.value = serverUiLang;
      if (skipTransCheck) skipTransCheck.checked = serverSkipTranslation;
      updateUI(providerSel.value, serverModel);
      statusEl.textContent = "";
    } catch {}
  }

  providerSel.addEventListener("change", () => {
    const d = DEFAULTS[providerSel.value] || {};
    updateUI(providerSel.value, d.model || "");
  });

  load();
  btn.onclick = () => { load(); dialog.showModal(); };
  closeBtn.onclick = () => dialog.close();
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", stopCodexPolling);

  saveBtn.onclick = async () => {
    const payload = {};
    const pv = providerSel.value;
    if (pv !== serverProvider) payload.provider = pv;
    if (keyInput.value.trim()) payload.api_key = keyInput.value.trim();
    else if (pv === "custom" && pv !== serverProvider) payload.api_key = "";
    const mv = modelSelect.value === "__custom__" ? modelInput.value.trim() : modelSelect.value;
    if (mv && mv !== serverModel) payload.model = mv;
    const bv = baseUrlInput.value.trim();
    if ((pv === "openai" || pv === "custom") && bv) payload.base_url = bv;
    const nlv = nativeLangSel ? nativeLangSel.value : "";
    if (nlv && nlv !== serverNativeLang) payload.native_language = nlv;
    const ulv = uiLangSel ? uiLangSel.value : "";
    if (ulv && ulv !== serverUiLang) payload.ui_language = ulv;
    const stv = skipTransCheck ? skipTransCheck.checked : false;
    if (stv !== serverSkipTranslation) payload.skip_translation = stv;
    if (!Object.keys(payload).length) {
      statusEl.textContent = I18n.t("settings.no_changes");
      return;
    }
    saveBtn.disabled = true;
    statusEl.textContent = I18n.t("settings.saving");
    try {
      const r = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const s = await r.json();
      serverProvider = s.provider || "";
      if (s.ui_language && s.ui_language !== serverUiLang) {
        serverUiLang = s.ui_language;
        await I18n.load(serverUiLang);
      }
      if (typeof Ask !== "undefined" && Ask.checkStatus) Ask.checkStatus();
      dialog.close();
    } catch (e) {
      statusEl.textContent = I18n.t("settings.save_failed", { msg: e.message });
    }
    saveBtn.disabled = false;
  };

  const resetBtn = document.getElementById("settingsReset");
  if (resetBtn) {
    resetBtn.onclick = async () => {
      // フォントサイズをデフォルトに
      const defaultSizes = {
        "--memo-font-size": 14,
        "--ai-font-size": 14,
        "--ask-font-size": 13.5,
      };
      await fetch("/api/font-sizes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(defaultSizes),
      }).catch(() => {});
      for (const [prop, val] of Object.entries(defaultSizes)) {
        document.documentElement.style.setProperty(prop, val + "px");
      }
      // AIパネルを表示
      const pane = els.sidePane;
      const resizer = els.resizer;
      if (pane && pane.style.display === "none") {
        pane.style.display = "";
        if (resizer) resizer.style.display = "";
      }
      const aiCheck = document.getElementById("settingsAiPanel");
      if (aiCheck) aiCheck.checked = true;
      // ダークモードを「OS の外観に合わせる」に戻す
      localStorage.removeItem("darkMode");
      const sysDark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.dataset.theme = sysDark ? "dark" : "";
      const dmc = document.getElementById("settingsDarkMode");
      if (dmc) dmc.checked = sysDark;
      localStorage.removeItem("pdfLight");
      delete document.documentElement.dataset.pdfLight;
      const plc = document.getElementById("settingsPdfLight");
      if (plc) plc.checked = false;
      // 母国語・UI言語・翻訳スキップをデフォルトに
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ native_language: "ja", ui_language: "ja", skip_translation: false }),
      }).catch(() => {});
      if (serverUiLang !== "ja") {
        serverUiLang = "ja";
        await I18n.load("ja");
      }
      // フォームをリロード
      load();
      statusEl.textContent = I18n.t("settings.reset_done");
    };
  }

  // アプリ起動時にモデル一覧をプリフェッチ（設定ダイアログを開く前にキャッシュ）
  (async () => {
    try {
      const r = await fetch("/api/settings");
      if (!r.ok) return;
      const s = await r.json();
      serverProvider = s.provider || "";
      serverModel = s.model || "";
      for (const p of s.providers || []) {
        const mr = await fetch("/api/provider-models/" + p, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        if (!mr.ok) continue;
        const data = await mr.json();
        if (data.models && data.models.length) providerModels[p] = data.models;
      }
    } catch {}
  })();
})();

/* ---------- 文字サイズ設定 ---------- */
(() => {
  const SLIDERS = [
    { range: "memoSizeRange", val: "memoSizeVal", prop: "--memo-font-size", def: 14 },
    { range: "aiSizeRange",   val: "aiSizeVal",   prop: "--ai-font-size",   def: 14 },
    { range: "askSizeRange",  val: "askSizeVal",  prop: "--ask-font-size",  def: 13.5 },
  ];
  let saveTimer = null;

  function applyAll(sizes) {
    for (const s of SLIDERS) {
      const v = sizes[s.prop] ?? s.def;
      document.documentElement.style.setProperty(s.prop, v + "px");
      const rangeEl = document.getElementById(s.range);
      const valEl = document.getElementById(s.val);
      if (rangeEl) rangeEl.value = v;
      if (valEl) valEl.textContent = v;
    }
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const data = {};
      for (const s of SLIDERS) {
        const rangeEl = document.getElementById(s.range);
        if (rangeEl) data[s.prop] = parseFloat(rangeEl.value);
      }
      fetch("/api/font-sizes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }).catch(() => {});
    }, 500);
  }

  for (const s of SLIDERS) {
    const rangeEl = document.getElementById(s.range);
    const valEl = document.getElementById(s.val);
    if (!rangeEl) continue;
    rangeEl.addEventListener("input", () => {
      const v = parseFloat(rangeEl.value);
      if (valEl) valEl.textContent = v;
      document.documentElement.style.setProperty(s.prop, v + "px");
      persist();
    });
  }

  (async () => {
    try {
      const r = await fetch("/api/font-sizes");
      if (r.ok) applyAll(await r.json());
    } catch {}
  })();
})();

/* ---------- i18n 初期化 ---------- */
(async () => {
  // I18n.ready を待っている描画があるので、どの経路でも必ず init を通す
  let uiLang = "ja";
  try {
    const r = await fetch("/api/settings");
    if (r.ok) uiLang = (await r.json()).ui_language || "ja";
  } catch {}
  await I18n.init(uiLang);
  if (typeof Ask !== "undefined" && Ask.checkStatus) Ask.checkStatus();
  if (typeof ExplainMode !== "undefined") ExplainMode.update();
})();

/* ---------- ウェルカムガイド（初回のみ） ---------- */
(async () => {
  const dialog = document.getElementById("welcomeDialog");
  const startBtn = document.getElementById("welcomeStart");
  if (!dialog || !startBtn) return;
  try {
    const r = await fetch("/api/welcomed");
    if (r.ok && (await r.json()).welcomed) return;
  } catch { return; }
  dialog.showModal();
  startBtn.onclick = () => {
    dialog.close();
    fetch("/api/welcomed", { method: "POST" }).catch(() => {});
  };
})();

/* ---------- 起動時: 最後に開いた PDF をキャッシュから自動復元 ---------- */
(async () => {
  try {
    const r = await fetch("/api/last-pdf");
    if (!r.ok) return;
    const { id, name } = await r.json();
    if (!id) return;
    await loadPdfFromCache(id, name || "document.pdf");
  } catch {}
})();

// デプロイ済みGASのウェブアプリURL
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycby1pUdTn6Xd_GEHEdKOcCZUV4Bb-FNOq_3zY2v-phQAM1-N68jkwkHsUeK-cHOm52rE/exec";
const STORAGE_KEY = "kanji_drill_progress_v2";
const PEN_MODE_KEY = "kanji_drill_pen_only_v1";

let allQuestions = [];
let currentCategory = "all";
let drawer = null;
let penOnlyMode = false;

// 単元ごとの進捗状態マップ: { [category]: { lap: 1, clearedIds: [...], queueIds: [...] } }
let progressStore = {};

// Web Audio API 効果音
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
function playTone(isCorrect) {
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.connect(gain);
  gain.connect(audioCtx.destination);

  const now = audioCtx.currentTime;
  if (isCorrect) {
    osc.type = 'sine';
    osc.frequency.setValueAtTime(659.25, now); // E5
    osc.frequency.setValueAtTime(880, now + 0.12); // A5
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.start(now);
    osc.stop(now + 0.45);
  } else {
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.start(now);
    osc.stop(now + 0.35);
  }
}

// 初期化
window.addEventListener('DOMContentLoaded', async () => {
  const canvas = document.getElementById('handwriting-canvas');
  drawer = createDrawingController(canvas);
  loadProgressFromStorage();
  initPenMode();
  setupScreenScrollLock();
  setupTitleSecretTap();
  await fetchQuestionsFromGAS();
});

// ==========================================
// Apple Pencil専用モード（パームリジェクション）
// ==========================================
function initPenMode() {
  try {
    penOnlyMode = localStorage.getItem(PEN_MODE_KEY) === 'true';
  } catch (e) {
    penOnlyMode = false;
  }
  updatePenModeUI();

  document.getElementById('btn-pen-mode').addEventListener('click', () => {
    setPenOnlyMode(!penOnlyMode);
  });
}

function setPenOnlyMode(enabled) {
  penOnlyMode = enabled;
  try {
    localStorage.setItem(PEN_MODE_KEY, String(enabled));
  } catch (e) {}
  updatePenModeUI();
}

function updatePenModeUI() {
  const btn = document.getElementById('btn-pen-mode');
  const guide = document.getElementById('canvas-guide-text');
  btn.classList.toggle('active', penOnlyMode);
  btn.setAttribute('aria-pressed', String(penOnlyMode));
  btn.textContent = penOnlyMode
    ? '🖊️ Apple Pencil専用：ON（手をついてもOK）'
    : '🖊️ Apple Pencil専用：OFF（指でも書ける）';

  if (guide) {
    guide.textContent = penOnlyMode
      ? '※ Apple Pencil専用モード中：画面に手をついたまま書けます（指で書く場合は上のボタンでOFF）'
      : '※ 枠の中に横書きで答えを書いてください（Apple Pencilを使うと自動で手をついても反応しなくなります）';
  }
}

// ==========================================
// 画面スクロール・スワイプ移動のロック
// ==========================================
function setupScreenScrollLock() {
  document.addEventListener('touchmove', (e) => {
    if (e.target.closest('.table-container')) return;
    if (document.body.classList.contains('screen-locked')) {
      e.preventDefault();
    }
  }, { passive: false });

  document.addEventListener('gesturestart', (e) => {
    e.preventDefault();
  }, { passive: false });
}

// GASから問題データと保存済み進捗を取得
async function fetchQuestionsFromGAS() {
  showView('loading-view');
  try {
    const cacheBuster = `${GAS_WEB_APP_URL}?t=${Date.now()}`;
    const res = await fetch(cacheBuster);
    const data = await res.json();
    if (data.status === 'success' && data.questions.length > 0) {
      allQuestions = data.questions.map((q, idx) => ({
        ...q,
        id: String(q.id || (idx + 1))
      }));

      // スプレッドシート「進捗」シートにデータがあれば優先して復元
      if (data.progress && typeof data.progress === 'object') {
        progressStore = data.progress;
        saveProgressToStorage();
      }

      setupCategories();
      syncCategoryProgress(currentCategory);
      updateHomeView();
      showView('home-view');
    } else {
      alert('スプレッドシートに問題データが見つかりませんでした。');
    }
  } catch (err) {
    console.error(err);
    alert('GASとの通信に失敗しました。URLとデプロイ設定（全員にアクセス許可）を確認してください。');
  }
}

// 画面切り替え管理
function showView(viewId) {
  const views = ['loading-view', 'home-view', 'quiz-view', 'lap-clear-view', 'admin-view'];
  views.forEach(id => {
    document.getElementById(id).classList.toggle('hidden', id !== viewId);
  });

  const isHome = (viewId === 'home-view');
  const isQuiz = (viewId === 'quiz-view');
  document.getElementById('btn-home').classList.toggle('hidden', !isQuiz);
  document.getElementById('category-select').classList.toggle('hidden', !isHome);

  document.body.classList.toggle('screen-locked', isQuiz);
  if (isQuiz) {
    window.scrollTo(0, 0);
  }
}

// 単元セレクトボックス生成
function setupCategories() {
  const select = document.getElementById('category-select');
  select.innerHTML = '<option value="all">すべての問題</option>';
  const categories = [...new Set(allQuestions.map(q => q.category))];
  categories.forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    select.appendChild(opt);
  });
  select.value = currentCategory;
}

document.getElementById('category-select').addEventListener('change', (e) => {
  currentCategory = e.target.value;
  syncCategoryProgress(currentCategory);
  updateHomeView();
});

// 対象単元の問題リスト取得
function getCategoryQuestions(category) {
  return category === 'all'
    ? allQuestions
    : allQuestions.filter(q => q.category === category);
}

// ローカルストレージ読み書き
function loadProgressFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) progressStore = JSON.parse(raw);
  } catch (e) {
    progressStore = {};
  }
}

function saveProgressToStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progressStore));
  } catch (e) {
    console.error('ローカル保存エラー:', e);
  }
}

// 進捗のみをGAS（「進捗」シート）に同期保存
function syncProgressOnlyToGAS() {
  fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      type: 'sync_progress',
      progress: progressStore
    })
  }).catch(err => console.error('進捗同期エラー:', err));
}

// スプレッドシートの問題追加・削除に合わせてキューを最新化
function syncCategoryProgress(category) {
  const qs = getCategoryQuestions(category);
  const validIds = qs.map(q => q.id);

  if (!progressStore[category]) {
    progressStore[category] = {
      lap: 1,
      clearedIds: [],
      queueIds: [...validIds]
    };
  } else {
    const state = progressStore[category];
    state.clearedIds = (state.clearedIds || []).filter(id => validIds.includes(id));
    state.queueIds = (state.queueIds || []).filter(id => validIds.includes(id));

    validIds.forEach(id => {
      if (!state.clearedIds.includes(id) && !state.queueIds.includes(id)) {
        state.queueIds.push(id);
      }
    });

    if (state.queueIds.length === 0 && validIds.length > 0 && state.clearedIds.length < validIds.length) {
      state.queueIds = validIds.filter(id => !state.clearedIds.includes(id));
    }
  }
  saveProgressToStorage();
}

// ホーム画面の表示更新
function updateHomeView() {
  syncCategoryProgress(currentCategory);
  const qs = getCategoryQuestions(currentCategory);
  const state = progressStore[currentCategory];

  const total = qs.length;
  const cleared = state.clearedIds.length;
  const remaining = Math.max(0, total - cleared);

  document.getElementById('stat-lap').textContent = `${state.lap}周目`;
  document.getElementById('stat-cleared').textContent = `${cleared} / ${total}問`;
  document.getElementById('stat-remaining').textContent = `${remaining}問`;
}

// 「問題を解く」ボタン
document.getElementById('btn-start').addEventListener('click', () => {
  syncCategoryProgress(currentCategory);
  const state = progressStore[currentCategory];
  const qs = getCategoryQuestions(currentCategory);

  if (qs.length === 0) {
    alert('この単元には問題がありません。');
    return;
  }

  if (state.queueIds.length === 0) {
    startNewLap(currentCategory);
  }

  showView('quiz-view');
  renderCurrentQuestion();
});

// 「ホームへ」ボタン
document.getElementById('btn-home').addEventListener('click', () => {
  updateHomeView();
  showView('home-view');
});

// 新しい周回を開始
function startNewLap(category) {
  const qs = getCategoryQuestions(category);
  const state = progressStore[category];
  state.lap += 1;
  state.clearedIds = [];
  state.queueIds = qs.map(q => q.id);
  saveProgressToStorage();
  syncProgressOnlyToGAS();
}

// 問題文の対象箇所を強調表示
function formatSentence(sentence, reading) {
  if (sentence.includes('<b>')) return sentence;
  if (reading && sentence.includes(reading)) {
    return sentence.replace(reading, `<b>${reading}</b>`);
  }
  return sentence;
}

// 現在の問題（キューの先頭）を描画
function renderCurrentQuestion() {
  const state = progressStore[currentCategory];
  const qs = getCategoryQuestions(currentCategory);

  if (state.queueIds.length === 0) {
    document.getElementById('lap-clear-title').textContent = `${state.lap}周目 全問クリア！`;
    showView('lap-clear-view');
    return;
  }

  const currentId = state.queueIds[0];
  const q = qs.find(item => item.id === currentId);
  if (!q) {
    state.queueIds.shift();
    saveProgressToStorage();
    renderCurrentQuestion();
    return;
  }

  const total = qs.length;
  const cleared = state.clearedIds.length;
  const remaining = total - cleared;

  document.getElementById('quiz-lap-badge').textContent = `${state.lap}周目`;
  document.getElementById('quiz-progress-badge').textContent = `クリア：${cleared} / ${total}問（残り ${remaining}問）`;
  document.getElementById('reading-hint').textContent = `よみ：${q.reading}`;
  document.getElementById('sentence-text').innerHTML = formatSentence(q.sentence, q.reading);

  // キャンバス・UIリセット
  drawer.clear();
  document.getElementById('feedback-area').classList.add('hidden');
  document.getElementById('draw-controls').classList.remove('hidden');
  document.getElementById('next-controls').classList.add('hidden');
  document.getElementById('btn-check').disabled = false;
}

// ==========================================
// 横長Canvasの描画コントローラ（パームリジェクション対応）
// ==========================================
function createDrawingController(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0f172a';

  let activePointerId = null;
  let strokes = [];
  let currentX = [];
  let currentY = [];

  function getPos(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: Math.round((e.clientX - rect.left) * scaleX),
      y: Math.round((e.clientY - rect.top) * scaleY)
    };
  }

  function isAllowedPointer(e) {
    if (e.pointerType === 'pen') {
      if (!penOnlyMode) {
        setPenOnlyMode(true);
      }
      return true;
    }
    if (e.pointerType === 'mouse') {
      return true;
    }
    if (e.pointerType === 'touch') {
      if (penOnlyMode) return false;
      if (!e.isPrimary) return false;
      if ((e.width && e.width > 22) || (e.height && e.height > 22)) return false;
      return true;
    }
    return false;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!isAllowedPointer(e)) return;
    if (activePointerId !== null) return;

    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {}

    const pos = getPos(e);
    currentX = [pos.x];
    currentY = [pos.y];
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  });

  canvas.addEventListener('pointermove', (e) => {
    e.preventDefault();
    if (activePointerId === null || e.pointerId !== activePointerId) return;

    const pos = getPos(e);
    currentX.push(pos.x);
    currentY.push(pos.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  });

  function endStroke(e) {
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    activePointerId = null;
    if (currentX.length > 0) {
      strokes.push([currentX, currentY]);
    }
    currentX = [];
    currentY = [];
  }

  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    strokes.forEach(([xs, ys]) => {
      ctx.beginPath();
      ctx.moveTo(xs[0], ys[0]);
      for (let i = 1; i < xs.length; i++) {
        ctx.lineTo(xs[i], ys[i]);
      }
      ctx.stroke();
    });
  }

  return {
    getStrokes: () => strokes,
    undo: () => {
      activePointerId = null;
      strokes.pop();
      redraw();
    },
    clear: () => {
      activePointerId = null;
      strokes = [];
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
}

document.getElementById('btn-undo').addEventListener('click', () => drawer.undo());
document.getElementById('btn-clear').addEventListener('click', () => drawer.clear());

// Google手書き認識API呼び出し
async function recognizeText(strokes) {
  if (strokes.length === 0) return [];
  const url = "https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8";
  const payload = {
    options: "enable_pre_space",
    requests: [{
      writing_guide: { writing_area_width: 900, writing_area_height: 260 },
      ink: strokes,
      language: "ja"
    }]
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (data[0] === "SUCCESS") {
    return data[1][0][1];
  }
  return [];
}

function normalizeStrictKana(str) {
  return str
    .replace(/リ/g, 'り')
    .replace(/ヘ/g, 'へ')
    .replace(/ベ/g, 'べ')
    .replace(/ペ/g, 'ぺ')
    .trim();
}

// 判定ボタン処理
document.getElementById('btn-check').addEventListener('click', async () => {
  const strokes = drawer.getStrokes();
  if (strokes.length === 0) {
    alert("文字を書いてから「判定する」を押してください。");
    return;
  }

  const btnCheck = document.getElementById('btn-check');
  btnCheck.disabled = true;

  const state = progressStore[currentCategory];
  const qs = getCategoryQuestions(currentCategory);
  const currentId = state.queueIds[0];
  const q = qs.find(item => item.id === currentId);

  let candidates = [];
  try {
    candidates = await recognizeText(strokes);
  } catch (err) {
    alert("文字認識通信でエラーが発生しました。");
    btnCheck.disabled = false;
    return;
  }

  const recognizedTopWord = candidates[0] || "（認識不可）";
  const normalizedExpected = normalizeStrictKana(q.answer);
  const normalizedTop1 = normalizeStrictKana(recognizedTopWord);

  const isMatched = (normalizedTop1 === normalizedExpected);

  const feedbackArea = document.getElementById('feedback-area');
  const feedbackMark = document.getElementById('feedback-mark');
  const feedbackDetail = document.getElementById('feedback-detail');
  const mainCard = document.getElementById('main-card');

  feedbackArea.classList.remove('hidden');
  playTone(isMatched);

  state.queueIds.shift();

  if (isMatched) {
    if (!state.clearedIds.includes(q.id)) {
      state.clearedIds.push(q.id);
    }
    feedbackMark.textContent = `⭕ 正解！「${q.answer}」`;
    feedbackMark.className = "feedback-mark ok";
    feedbackDetail.textContent = `認識された文字：${recognizedTopWord}`;
  } else {
    const insertIndex = Math.min(5, state.queueIds.length);
    state.queueIds.splice(insertIndex, 0, q.id);

    feedbackMark.textContent = `❌ 不正解… 正解は「${q.answer}」`;
    feedbackMark.className = "feedback-mark ng";
    feedbackDetail.textContent = `あなたの書いた字の認識結果：${recognizedTopWord}（5問先に再出題されます）`;
    mainCard.classList.remove('shake');
    void mainCard.offsetWidth;
    mainCard.classList.add('shake');
  }

  saveProgressToStorage();

  const total = qs.length;
  const cleared = state.clearedIds.length;
  const remaining = total - cleared;
  document.getElementById('quiz-progress-badge').textContent = `クリア：${cleared} / ${total}問（残り ${remaining}問）`;

  document.getElementById('draw-controls').classList.add('hidden');
  document.getElementById('next-controls').classList.remove('hidden');

  // バックグラウンドでGASに正誤記録と最新進捗を同時送信
  sendResultToGAS({
    type: 'answer',
    id: q.id,
    sentence: q.sentence,
    answer: q.answer,
    recognized: recognizedTopWord,
    isCorrect: isMatched,
    progress: progressStore
  });
});

function sendResultToGAS(record) {
  fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(record)
  }).catch(err => console.error('履歴・進捗保存エラー:', err));
}

// 次の問題へ
document.getElementById('btn-next').addEventListener('click', () => {
  renderCurrentQuestion();
});

// 1周クリア後のボタン
document.getElementById('btn-next-lap').addEventListener('click', () => {
  startNewLap(currentCategory);
  showView('quiz-view');
  renderCurrentQuestion();
});

document.getElementById('btn-clear-home').addEventListener('click', () => {
  startNewLap(currentCategory);
  updateHomeView();
  showView('home-view');
});

// ==========================================
// タイトル5タップ：SSシートデータ確認画面
// ==========================================
function setupTitleSecretTap() {
  const titleEl = document.getElementById('app-title');
  let tapCount = 0;
  let tapTimer = null;

  titleEl.addEventListener('click', () => {
    tapCount++;
    clearTimeout(tapTimer);
    if (tapCount >= 5) {
      tapCount = 0;
      openAdminView();
    } else {
      tapTimer = setTimeout(() => {
        tapCount = 0;
      }, 1500);
    }
  });
}

function openAdminView() {
  syncCategoryProgress(currentCategory);
  const state = progressStore[currentCategory];
  const tbody = document.getElementById('ss-table-body');
  tbody.innerHTML = '';

  allQuestions.forEach(q => {
    const tr = document.createElement('tr');
    const isCleared = state.clearedIds.includes(q.id);
    const cleanSentence = q.sentence.replace(/<[^>]*>/g, '');

    tr.innerHTML = `
      <td>${escapeHtml(q.id)}</td>
      <td>${escapeHtml(cleanSentence)}</td>
      <td>${escapeHtml(q.reading)}</td>
      <td><strong>${escapeHtml(q.answer)}</strong></td>
      <td>${escapeHtml(q.category)}</td>
      <td>
        <span class="status-pill ${isCleared ? 'done' : 'todo'}">
          ${isCleared ? 'クリア済' : '未クリア'}
        </span>
      </td>
    `;
    tbody.appendChild(tr);
  });

  showView('admin-view');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.getElementById('btn-admin-back').addEventListener('click', () => {
  updateHomeView();
  showView('home-view');
});

document.getElementById('btn-reload-ss').addEventListener('click', async () => {
  await fetchQuestionsFromGAS();
  openAdminView();
});

document.getElementById('btn-reset-progress').addEventListener('click', () => {
  if (!confirm('現在の周回とクリア状況を1周目（0問クリア）にリセットしますか？')) return;
  delete progressStore[currentCategory];
  syncCategoryProgress(currentCategory);
  syncProgressOnlyToGAS();
  openAdminView();
});

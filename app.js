// デプロイ済みGASのウェブアプリURL
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycby1pUdTn6Xd_GEHEdKOcCZUV4Bb-FNOq_3zY2v-phQAM1-N68jkwkHsUeK-cHOm52rE/exec";
const PEN_MODE_KEY = "kanji_drill_pen_only_v1";

let allQuestions = [];
let currentCategory = "all";
let currentLap = 1;       // 現在の周回（1 = F列, 2 = G列, 3 = H列...）
let queueIds = [];        // 今周の未クリア問題IDキュー
let drawer = null;
let penOnlyMode = false;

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

// ==========================================
// GAS「問題」シート（F列以降が1周目・2周目…）からデータ取得
// ==========================================
async function fetchQuestionsFromGAS() {
  showView('loading-view');
  try {
    const cacheBuster = `${GAS_WEB_APP_URL}?t=${Date.now()}`;
    const res = await fetch(cacheBuster);
    const data = await res.json();
    if (data.status === 'success' && data.questions.length > 0) {
      allQuestions = data.questions.map((q, idx) => ({
        ...q,
        id: String(q.id || (idx + 1)),
        results: Array.isArray(q.results) ? q.results : []
      }));

      setupCategories();
      rebuildQueueFromSheet(currentCategory, true);
      updateHomeView();
      showView('home-view');
    } else {
      alert('スプレッドシートの「問題」シートにデータが見つかりませんでした。');
    }
  } catch (err) {
    console.error(err);
    alert('GASとの通信に失敗しました。URLとデプロイ設定（全員にアクセス許可）を確認してください。');
  }
}

// 「○」判定ヘルパー（全角・半角の丸に対応）
function isCircleMark(val) {
  const s = String(val || '').trim();
  return s === '○' || s === '〇';
}

// シートのF列以降を見て、現在の周回(lap)と未クリアキューを計算
function rebuildQueueFromSheet(category, resetQueueOrder = false) {
  const qs = getCategoryQuestions(category);
  if (qs.length === 0) {
    currentLap = 1;
    queueIds = [];
    return;
  }

  // F列(index 0 = 1周目)から順に調べ、全員が「○」ではない最初の列を現在の周回とする
  let lapIndex = 0;
  while (true) {
    const allClearedInThisLap = qs.every(q => isCircleMark(q.results[lapIndex]));
    if (!allClearedInThisLap) {
      break;
    }
    lapIndex++;
  }

  const detectedLap = lapIndex + 1;
  const unclearedIds = qs
    .filter(q => !isCircleMark(q.results[lapIndex]))
    .map(q => q.id);

  if (resetQueueOrder || detectedLap !== currentLap || queueIds.length === 0) {
    currentLap = detectedLap;
    queueIds = [...unclearedIds];
  } else {
    // 既存の並び順（5問先挿入など）を維持しつつ、すでに○になった問題を除外
    queueIds = queueIds.filter(id => unclearedIds.includes(id));
    unclearedIds.forEach(id => {
      if (!queueIds.includes(id)) queueIds.push(id);
    });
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
  rebuildQueueFromSheet(currentCategory, true);
  updateHomeView();
});

// 対象単元の問題リスト取得
function getCategoryQuestions(category) {
  return category === 'all'
    ? allQuestions
    : allQuestions.filter(q => q.category === category);
}

// ホーム画面の表示更新
function updateHomeView() {
  rebuildQueueFromSheet(currentCategory, false);
  const qs = getCategoryQuestions(currentCategory);
  const lapIndex = currentLap - 1;

  const total = qs.length;
  const cleared = qs.filter(q => isCircleMark(q.results[lapIndex])).length;
  const remaining = Math.max(0, total - cleared);

  document.getElementById('stat-lap').textContent = `${currentLap}周目`;
  document.getElementById('stat-cleared').textContent = `${cleared} / ${total}問`;
  document.getElementById('stat-remaining').textContent = `${remaining}問`;
}

// 「問題を解く」ボタン
document.getElementById('btn-start').addEventListener('click', () => {
  rebuildQueueFromSheet(currentCategory, false);
  const qs = getCategoryQuestions(currentCategory);

  if (qs.length === 0) {
    alert('この単元には問題がありません。');
    return;
  }

  showView('quiz-view');
  renderCurrentQuestion();
});

// 「ホームへ」ボタン
document.getElementById('btn-home').addEventListener('click', () => {
  updateHomeView();
  showView('home-view');
});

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
  const qs = getCategoryQuestions(currentCategory);
  const lapIndex = currentLap - 1;

  if (queueIds.length === 0) {
    document.getElementById('lap-clear-title').textContent = `${currentLap}周目 全問クリア！`;
    showView('lap-clear-view');
    return;
  }

  const currentId = queueIds[0];
  const q = qs.find(item => item.id === currentId);
  if (!q) {
    queueIds.shift();
    renderCurrentQuestion();
    return;
  }

  const total = qs.length;
  const cleared = qs.filter(item => isCircleMark(item.results[lapIndex])).length;
  const remaining = total - cleared;

  document.getElementById('quiz-lap-badge').textContent = `${currentLap}周目`;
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
      // 指先（通常25〜60px程度）は許可し、手のひら全体（90px超）のみ除外
      if ((e.width && e.width > 90) || (e.height && e.height > 90)) return false;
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

// 判定ボタン処理（「問題」シートの該当周回列に ○ または × を記録）
document.getElementById('btn-check').addEventListener('click', async () => {
  const strokes = drawer.getStrokes();
  if (strokes.length === 0) {
    alert("文字を書いてから「判定する」を押してください。");
    return;
  }

  const btnCheck = document.getElementById('btn-check');
  btnCheck.disabled = true;

  const qs = getCategoryQuestions(currentCategory);
  const currentId = queueIds[0];
  const q = qs.find(item => item.id === currentId);
  const lapIndex = currentLap - 1;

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

  queueIds.shift();

  // メモリ上のシート配列にも即座に「○」または「×」を反映
  while (q.results.length <= lapIndex) {
    q.results.push('');
  }
  q.results[lapIndex] = isMatched ? '○' : '×';

  if (isMatched) {
    feedbackMark.textContent = `⭕ 正解！「${q.answer}」`;
    feedbackMark.className = "feedback-mark ok";
    feedbackDetail.textContent = `認識された文字：${recognizedTopWord}`;
  } else {
    // 間違えた問題は5問先に再出題
    const insertIndex = Math.min(5, queueIds.length);
    queueIds.splice(insertIndex, 0, q.id);

    feedbackMark.textContent = `❌ 不正解… 正解は「${q.answer}」`;
    feedbackMark.className = "feedback-mark ng";
    feedbackDetail.textContent = `あなたの書いた字の認識結果：${recognizedTopWord}（5問先に再出題されます）`;
    mainCard.classList.remove('shake');
    void mainCard.offsetWidth;
    mainCard.classList.add('shake');
  }

  const total = qs.length;
  const cleared = qs.filter(item => isCircleMark(item.results[lapIndex])).length;
  const remaining = total - cleared;
  document.getElementById('quiz-progress-badge').textContent = `クリア：${cleared} / ${total}問（残り ${remaining}問）`;

  document.getElementById('draw-controls').classList.add('hidden');
  document.getElementById('next-controls').classList.remove('hidden');

  // バックグラウンドでGASへ送信（「問題」シートのF列以降に ○ / × を書き込み）
  sendResultToGAS({
    type: 'answer',
    id: q.id,
    lap: currentLap,
    sentence: q.sentence,
    answer: q.answer,
    recognized: recognizedTopWord,
    isCorrect: isMatched
  });
});

function sendResultToGAS(record) {
  fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(record)
  }).catch(err => console.error('シート記録エラー:', err));
}

// 次の問題へ
document.getElementById('btn-next').addEventListener('click', () => {
  renderCurrentQuestion();
});

// 1周クリア後のボタン（次の周回へ自動で繰り上がり）
document.getElementById('btn-next-lap').addEventListener('click', () => {
  rebuildQueueFromSheet(currentCategory, true);
  showView('quiz-view');
  renderCurrentQuestion();
});

document.getElementById('btn-clear-home').addEventListener('click', () => {
  rebuildQueueFromSheet(currentCategory, true);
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
  const thead = document.getElementById('ss-table-head');
  const tbody = document.getElementById('ss-table-body');

  // 最大周回数に合わせて列ヘッダー（1周目, 2周目...）を動的生成
  const maxLaps = Math.max(1, currentLap, ...allQuestions.map(q => q.results.length));
  let headHtml = '<th>ID</th><th>問題文</th><th>読み</th><th>正解</th><th>単元</th>';
  for (let i = 1; i <= maxLaps; i++) {
    headHtml += `<th>${i}周目</th>`;
  }
  thead.innerHTML = headHtml;

  tbody.innerHTML = '';
  allQuestions.forEach(q => {
    const tr = document.createElement('tr');
    const cleanSentence = q.sentence.replace(/<[^>]*>/g, '');

    let rowHtml = `
      <td>${escapeHtml(q.id)}</td>
      <td>${escapeHtml(cleanSentence)}</td>
      <td>${escapeHtml(q.reading)}</td>
      <td><strong>${escapeHtml(q.answer)}</strong></td>
      <td>${escapeHtml(q.category)}</td>
    `;

    for (let i = 0; i < maxLaps; i++) {
      const val = String(q.results[i] || '').trim();
      if (isCircleMark(val)) {
        rowHtml += '<td><span class="mark-ok">○</span></td>';
      } else if (val === '×' || val === '✕') {
        rowHtml += '<td><span class="mark-ng">×</span></td>';
      } else {
        rowHtml += '<td><span class="mark-empty">-</span></td>';
      }
    }

    tr.innerHTML = rowHtml;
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

document.getElementById('btn-reset-progress').addEventListener('click', async () => {
  if (!confirm('「問題」シートのF列以降の○/×をすべて消去して1周目に戻しますか？')) return;

  // メモリ上をクリア
  allQuestions.forEach(q => {
    if (currentCategory === 'all' || q.category === currentCategory) {
      q.results = [];
    }
  });
  rebuildQueueFromSheet(currentCategory, true);
  openAdminView();

  // GAS側にもF列以降クリアを送信
  fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      type: 'reset',
      category: currentCategory
    })
  }).catch(err => console.error('リセットエラー:', err));
});

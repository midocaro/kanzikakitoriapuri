// デプロイ済みGASのウェブアプリURL
const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycby1pUdTn6Xd_GEHEdKOcCZUV4Bb-FNOq_3zY2v-phQAM1-N68jkwkHsUeK-cHOm52rE/exec";

let allQuestions = [];
let currentList = [];
let currentIndex = 0;
let score = 0;
let canvases = []; // 文字マスごとの描画管理オブジェクト配列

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
    // ピンポン♪
    osc.type = 'sine';
    osc.frequency.setValueAtTime(659.25, now); // E5
    osc.frequency.setValueAtTime(880, now + 0.12); // A5
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.start(now);
    osc.stop(now + 0.45);
  } else {
    // ブブー
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.start(now);
    osc.stop(now + 0.35);
  }
}

// 初期化：GASから問題データを一括取得
window.addEventListener('DOMContentLoaded', async () => {
  try {
    const res = await fetch(GAS_WEB_APP_URL);
    const data = await res.json();
    if (data.status === 'success' && data.questions.length > 0) {
      allQuestions = data.questions;
      setupCategories();
      startQuiz('all');
    } else {
      alert('スプレッドシートに問題データが見つかりませんでした。');
    }
  } catch (err) {
    console.error(err);
    alert('GASとの通信に失敗しました。URLとデプロイ設定（全員にアクセス許可）を確認してください。');
  }
});

// 単元セレクトボックスの生成
function setupCategories() {
  const select = document.getElementById('category-select');
  const categories = [...new Set(allQuestions.map(q => q.category))];
  categories.forEach(cat => {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    select.appendChild(opt);
  });
  select.addEventListener('change', (e) => startQuiz(e.target.value));
}

// クイズ開始
function startQuiz(category) {
  currentList = category === 'all'
    ? [...allQuestions]
    : allQuestions.filter(q => q.category === category);

  currentIndex = 0;
  score = 0;

  document.getElementById('loading-view').classList.add('hidden');
  document.getElementById('result-view').classList.add('hidden');
  document.getElementById('quiz-view').classList.remove('hidden');

  renderQuestion();
}

// 問題表示と文字数に応じたCanvas生成
function renderQuestion() {
  const q = currentList[currentIndex];
  document.getElementById('progress-badge').textContent = `${currentIndex + 1} / ${currentList.length}`;
  document.getElementById('reading-hint').textContent = `よみ：${q.reading}`;
  document.getElementById('sentence-text').innerHTML = q.sentence;

  // UIリセット
  document.getElementById('feedback-area').classList.add('hidden');
  document.getElementById('draw-controls').classList.remove('hidden');
  document.getElementById('next-controls').classList.add('hidden');
  document.getElementById('btn-check').disabled = false;

  const wrapper = document.getElementById('canvas-wrapper');
  wrapper.innerHTML = '';
  canvases = [];

  const charCount = q.answer.length;
  for (let i = 0; i < charCount; i++) {
    const box = document.createElement('div');
    box.className = 'char-box';
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 240;
    box.appendChild(canvas);
    wrapper.appendChild(box);

    canvases.push(createDrawingController(canvas));
  }
}

// 各Canvasの描画＆ストローク座標記録コントローラ
function createDrawingController(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0f172a';

  let isDrawing = false;
  let strokes = []; // [[[x1,x2..], [y1,y2..]], ...]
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

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    isDrawing = true;
    const pos = getPos(e);
    currentX = [pos.x];
    currentY = [pos.y];
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!isDrawing) return;
    e.preventDefault();
    const pos = getPos(e);
    currentX.push(pos.x);
    currentY.push(pos.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  });

  function endStroke(e) {
    if (!isDrawing) return;
    isDrawing = false;
    if (currentX.length > 0) {
      strokes.push([currentX, currentY]);
    }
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
    undo: () => { strokes.pop(); redraw(); },
    clear: () => { strokes = []; ctx.clearRect(0, 0, canvas.width, canvas.height); }
  };
}

// 1画もどす（一番後ろの書かれているマスから1画消す）
document.getElementById('btn-undo').addEventListener('click', () => {
  for (let i = canvases.length - 1; i >= 0; i--) {
    if (canvases[i].getStrokes().length > 0) {
      canvases[i].undo();
      break;
    }
  }
});

// ぜんぶ消す
document.getElementById('btn-clear').addEventListener('click', () => {
  canvases.forEach(c => c.clear());
});

// 1マス分のストロークをGoogle手書き認識APIに送信して候補を取得
async function recognizeChar(strokes) {
  if (strokes.length === 0) return [];
  const url = "https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8";
  const payload = {
    options: "enable_pre_space",
    requests: [{
      writing_guide: { writing_area_width: 240, writing_area_height: 240 },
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
    return data[1][0][1]; // 認識候補の配列（例: ["起", "記", "紀"...]）
  }
  return [];
}

// 判定ボタン処理
document.getElementById('btn-check').addEventListener('click', async () => {
  const btnCheck = document.getElementById('btn-check');
  btnCheck.disabled = true;

  const q = currentList[currentIndex];
  const expectedChars = [...q.answer];
  let recognizedTopWord = "";
  let allMatched = true;

  try {
    for (let i = 0; i < expectedChars.length; i++) {
      const candidates = await recognizeChar(canvases[i].getStrokes());
      const topChar = candidates[0] || "（未記入）";
      recognizedTopWord += topChar;

      // 上位3候補以内に正解漢字が含まれていれば合格とする（手書きのゆらぎ許容）
      const top3 = candidates.slice(0, 3);
      if (!top3.includes(expectedChars[i])) {
        allMatched = false;
      }
    }
  } catch (err) {
    alert("文字認識通信でエラーが発生しました。");
    btnCheck.disabled = false;
    return;
  }

  // 判定結果の表示
  const feedbackArea = document.getElementById('feedback-area');
  const feedbackMark = document.getElementById('feedback-mark');
  const feedbackDetail = document.getElementById('feedback-detail');
  const mainCard = document.getElementById('main-card');

  feedbackArea.classList.remove('hidden');
  playTone(allMatched);

  if (allMatched) {
    score++;
    feedbackMark.textContent = `⭕ 正解！「${q.answer}」`;
    feedbackMark.className = "feedback-mark ok";
    feedbackDetail.textContent = `認識された文字：${recognizedTopWord}`;
  } else {
    feedbackMark.textContent = `❌ おしい！正解は「${q.answer}」`;
    feedbackMark.className = "feedback-mark ng";
    feedbackDetail.textContent = `あなたの書いた字の認識結果：${recognizedTopWord}`;
    mainCard.classList.remove('shake');
    void mainCard.offsetWidth; // リフロー強制
    mainCard.classList.add('shake');
  }

  // ボタン切り替え
  document.getElementById('draw-controls').classList.add('hidden');
  document.getElementById('next-controls').classList.remove('hidden');

  // バックグラウンドでGASに正誤記録を送信（画面は待たせない）
  sendResultToGAS({
    id: q.id,
    sentence: q.sentence,
    answer: q.answer,
    recognized: recognizedTopWord,
    isCorrect: allMatched
  });
});

// GASへ正誤履歴をPOST送信
function sendResultToGAS(record) {
  fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(record)
  }).catch(err => console.error('履歴保存エラー:', err));
}

// 書き直すボタン
document.getElementById('btn-retry').addEventListener('click', () => {
  canvases.forEach(c => c.clear());
  document.getElementById('feedback-area').classList.add('hidden');
  document.getElementById('draw-controls').classList.remove('hidden');
  document.getElementById('next-controls').classList.add('hidden');
  document.getElementById('btn-check').disabled = false;
});

// 次の問題へ
document.getElementById('btn-next').addEventListener('click', () => {
  currentIndex++;
  if (currentIndex < currentList.length) {
    renderQuestion();
  } else {
    document.getElementById('quiz-view').classList.add('hidden');
    document.getElementById('result-view').classList.remove('hidden');
    document.getElementById('final-score').textContent = `${score} / ${currentList.length} 問 正解`;
  }
});

// もういちど挑戦する
document.getElementById('btn-restart').addEventListener('click', () => {
  const currentCat = document.getElementById('category-select').value;
  startQuiz(currentCat);
});

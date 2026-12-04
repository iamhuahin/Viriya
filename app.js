const API_URL = "วาง_URL_ของ_APPS_SCRIPT_วิริยะ_ตรงนี้";

// ==================== 1. INDEXED DB (แยกฐานข้อมูลชื่อ ViriyaDB) ====================
const DB_NAME = 'ViriyaDB';
const DB_VERSION = 1;
let dbInstance = null;

function openDB() {
  return new Promise((resolve, reject) => {
    if (dbInstance) return resolve(dbInstance);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('subjects')) db.createObjectStore('subjects', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'key' });
    };
    req.onsuccess = e => { dbInstance = e.target.result; resolve(dbInstance); };
    req.onerror = e => reject(e.target.error);
  });
}

async function dbGetAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(storeName, data) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(data);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function dbClear(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ==================== 2. GLOBAL STATE & INIT ====================
let allSubjects = [];
let userProgress = {}; // key: `${subjectName}_${rowIndex}` -> { status: 'correct'|'wrong', seen: bool }
let speechDict = {};
let currentFontScale = 1.0;

let quizQueue = [];
let currentQuizIdx = 0;
let currentSubjectItems = [];
let quizConfig = {};
let timerInterval = null;
let timeRemaining = 0;
let isPaused = false;
let isAnswered = false;
let sessionStats = { correct: 0, wrongList: [] };

let modalRowIndex = 0;
let browsePage = 1;
const PAGE_SIZE = 50;
const CHOICE_KEYS = ['ก', 'ข', 'ค', 'ง'];

window.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  loadPreferences();
  await loadDictionary();
  await loadLocalData();
});

function loadPreferences() {
  const savedView = localStorage.getItem('viriya_view') || (window.innerWidth >= 1024 ? 'view-pc' : window.innerWidth >= 600 ? 'view-tablet' : 'view-mobile');
  setDeviceView(savedView);
  const savedFont = parseFloat(localStorage.getItem('viriya_font') || '1.0');
  applyFontScale(savedFont);
}

function setDeviceView(viewClass) {
  document.getElementById('app-shell').className = viewClass;
  localStorage.setItem('viriya_view', viewClass);
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === viewClass));
}

function applyFontScale(scale) {
  currentFontScale = Math.round(scale * 100) / 100;
  document.documentElement.style.setProperty('--font-scale', currentFontScale);
  localStorage.setItem('viriya_font', currentFontScale);

  const btnReset = document.getElementById('btn-font-reset');
  const btnInc = document.getElementById('btn-font-inc');
  if (currentFontScale <= 1.0) {
    btnReset.classList.add('active');
    btnInc.classList.remove('active');
  } else {
    btnReset.classList.remove('active');
    btnInc.classList.add('active');
  }
}

function resetFontScale() { applyFontScale(1.0); }
function increaseFontScale() { if (currentFontScale < 1.6) applyFontScale(currentFontScale + 0.15); }

// ==================== 3. SYNC & DATA LOADING ====================
async function loadLocalData() {
  const banner = document.getElementById('status-banner');
  allSubjects = await dbGetAll('subjects');
  const progArr = await dbGetAll('progress');
  userProgress = {};
  progArr.forEach(p => userProgress[p.key] = p);

  if (allSubjects.length === 0) {
    banner.innerText = 'ยังไม่มีข้อมูลในเครื่อง กำลังซิงก์จาก Google Sheets ครั้งแรก...';
    await syncFromSheet();
  } else {
    const totalQ = allSubjects.reduce((sum, s) => sum + s.items.length, 0);
    const lastSync = localStorage.getItem('viriya_last_sync') || '-';
    banner.innerText = `พร้อมใช้งานออฟไลน์ (${allSubjects.length} วิชา, ${totalQ} ข้อ) | ซิงก์ล่าสุด: ${lastSync}`;
    populateSubjectDropdowns();
  }
}

async function syncFromSheet() {
  const btn = document.getElementById('btn-sync');
  const banner = document.getElementById('status-banner');
  btn.disabled = true;
  btn.innerText = '⏳ กำลังซิงก์...';

  try {
    const res = await fetch(API_URL);
    const data = await res.json();
    if (data && Array.isArray(data.subjects)) {
      await dbClear('subjects');
      for (const subj of data.subjects) {
        await dbPut('subjects', subj);
      }
      allSubjects = data.subjects;
      const nowStr = new Date().toLocaleString('th-TH');
      localStorage.setItem('viriya_last_sync', nowStr);
      const totalQ = allSubjects.reduce((sum, s) => sum + s.items.length, 0);
      banner.innerText = `ซิงก์สำเร็จ! (${allSubjects.length} วิชา, ${totalQ} ข้อ) | อัปเดต: ${nowStr}`;
      populateSubjectDropdowns();
    }
  } catch (err) {
    banner.innerText = '⚠️ ซิงก์ไม่สำเร็จ (ใช้ข้อมูลออฟไลน์ที่มีอยู่): ' + err.message;
  } finally {
    btn.disabled = false;
    btn.innerText = '🔄 ซิงก์ข้อมูล';
  }
}

function populateSubjectDropdowns() {
  const selSetup = document.getElementById('select-subject');
  const selBrowse = document.getElementById('browse-subject');
  selSetup.innerHTML = '';
  selBrowse.innerHTML = '';

  allSubjects.forEach((s, idx) => {
    selSetup.add(new Option(`${s.name} (${s.items.length} ข้อ)`, idx));
    selBrowse.add(new Option(`${s.name} (${s.items.length} ข้อ)`, idx));
  });
  onSubjectChange();
  onBrowseSubjectChange();
}

function onSubjectChange() {
  const idx = document.getElementById('select-subject').value;
  const subj = allSubjects[idx];
  if (!subj) return;

  const cats = [...new Set(subj.items.map(i => i.category || 'ทั่วไป'))];
  const selCat = document.getElementById('select-category');
  selCat.innerHTML = '';
  cats.forEach(c => selCat.add(new Option(c, c)));

  document.getElementById('input-start').value = 1;
  document.getElementById('input-end').value = subj.items.length;
}

function toggleFilterInputs() {
  const val = document.querySelector('input[name="filterType"]:checked').value;
  document.getElementById('filter-range-box').classList.toggle('hidden', val !== 'range');
  document.getElementById('filter-cat-box').classList.toggle('hidden', val !== 'category');
  document.getElementById('filter-status-box').classList.toggle('hidden', val !== 'status');
}

function toggleDelayInput() {
  const lvl = document.getElementById('select-level').value;
  document.getElementById('delay-setting-box').classList.toggle('hidden', lvl !== '2');
}

// ==================== 4. SMART TTS & MULTI-CHOICE EXPLANATION ====================
async function loadDictionary() {
  try {
    const res = await fetch('./dictionary.json');
    const data = await res.json();
    speechDict = { ...data.abbreviations, ...data.engineer_terms };
  } catch (e) {}
}

function thaiToArabic(text) {
  const map = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'];
  return String(text).replace(/[๐-๙]/g, m => map.indexOf(m));
}

function arabicToThai(text) {
  const map = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'];
  return String(text).replace(/[0-9]/g, m => map[parseInt(m)]);
}

function cleanSpeechText(raw) {
  if (!raw) return '';
  let text = thaiToArabic(String(raw).trim());
  const keys = Object.keys(speechDict).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'g'), ` ${speechDict[k]} `);
  }
  return text.replace(/\s+/g, ' ').trim();
}

// สร้างคำอ่านเฉลยอัจฉริยะ (อ่านเนื้อหาจริงของข้อถูก และขยายความเมื่อเจอ "ถูกทุกข้อ" หรือ "ถูกทั้งข้อ...")
function buildSmartAnswerSpeech(item) {
  const correctKey = normalizeChoiceKey(item.correct);
  const ansText = (item.choices[correctKey] || '').trim();
  if (!ansText) return '';

  // กรณี "ถูกทุกข้อ" -> อ่านไล่ตัวเลือก ก, ข, ค (ที่ไม่ใช่ตัวเลือก "ถูกทุกข้อ" เอง)
  if (ansText.includes('ถูกทุกข้อ')) {
    const parts = [];
    CHOICE_KEYS.forEach(k => {
      if (k !== correctKey && item.choices[k]) {
        parts.push(`ข้อ ${k}. ${item.choices[k]}`);
      }
    });
    return `คำตอบที่ถูกต้องคือ ถูกทุกข้อ ได้แก่ ${parts.join(' , ')}`;
  }

  // กรณี "ถูกทั้งข้อ ข. และ ค." หรือมีการอ้างอิงตัวเลือก ก ข ค ง ในคำตอบ
  const mentionedKeys = [];
  CHOICE_KEYS.forEach(k => {
    if (k !== correctKey && new RegExp(`ข้อ\\s*${k}|${k}\\.`).test(ansText)) {
      mentionedKeys.push(k);
    }
  });

  if (mentionedKeys.length >= 2) {
    const parts = mentionedKeys.map(k => `ข้อ ${k}. ${item.choices[k]}`);
    return `คำตอบที่ถูกต้องคือ ${ansText} ได้แก่ ${parts.join(' และ ')}`;
  }

  return `คำตอบที่ถูกต้องคือ ข้อ ${correctKey}. ${ansText}`;
}

function normalizeChoiceKey(rawKey) {
  const k = String(rawKey || '').trim().replace('.', '');
  if (CHOICE_KEYS.includes(k)) return k;
  const mapNum = { '1': 'ก', '2': 'ข', '3': 'ค', '4': 'ง', '๑': 'ก', '๒': 'ข', '๓': 'ค', '๔': 'ง' };
  return mapNum[k] || k;
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const cleanText = cleanSpeechText(text);
  if (!cleanText) return;

  const utter = new SpeechSynthesisUtterance(cleanText);
  utter.lang = 'th-TH';
  utter.rate = parseFloat(document.getElementById('select-rate').value || '1');
  window.speechSynthesis.speak(utter);
}

// ==================== 5. SCREEN NAVIGATION & QUIZ ENGINE ====================
function showScreen(name) {
  clearTimers();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();

  const isHome = name === 'setup';
  document.getElementById('home-only-device').classList.toggle('hidden', !isHome);
  document.getElementById('btn-sync').classList.toggle('hidden', !isHome);
  document.getElementById('status-banner').classList.toggle('hidden', !isHome);

  ['setup', 'quiz', 'summary', 'browse'].forEach(s => {
    document.getElementById(`screen-${s}`).classList.toggle('hidden', s !== name);
  });
  if (name === 'browse') renderBrowseList();
}

function startQuiz(customQueue = null) {
  const subjIdx = document.getElementById('select-subject').value;
  const subj = allSubjects[subjIdx];
  if (!subj) return alert('กรุณาซิงก์ข้อมูลข้อสอบก่อนเริ่มติวครับ');

  currentSubjectItems = subj.items;
  quizConfig = {
    subjectName: subj.name,
    level: document.getElementById('select-level').value,
    delaySec: parseInt(document.getElementById('input-delay').value || '15'),
    tts: document.getElementById('select-tts').value === 'on'
  };

  if (customQueue) {
    quizQueue = customQueue;
  } else {
    const filterType = document.querySelector('input[name="filterType"]:checked').value;
    let filtered = [...subj.items];

    if (filterType === 'range') {
      const start = parseInt(document.getElementById('input-start').value || '1');
      const end = parseInt(document.getElementById('input-end').value || subj.items.length);
      filtered = filtered.filter(item => {
        const num = parseInt(thaiToArabic(item.no)) || item.rowIndex;
        return num >= start && num <= end;
      });
    } else if (filterType === 'category') {
      const cat = document.getElementById('select-category').value;
      filtered = filtered.filter(item => (item.category || 'ทั่วไป') === cat);
    } else if (filterType === 'status') {
      const st = document.getElementById('select-status').value;
      filtered = filtered.filter(item => {
        const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
        if (st === 'wrong') return p.status === 'wrong';
        if (st === 'correct') return p.status === 'correct';
        if (st === 'unseen') return !p.seen;
        return true;
      });
    }

    if (filtered.length === 0) return alert('ไม่พบข้อสอบตามเงื่อนไขที่เลือกครับ');

    if (document.getElementById('select-order').value === 'shuffle') {
      for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [filtered[i], filtered[j]] = [filtered[j], filtered[i]];
      }
    }
    quizQueue = filtered;
  }

  currentQuizIdx = 0;
  sessionStats = { correct: 0, wrongList: [] };
  showScreen('quiz');
  renderQuizQuestion();
}

function renderQuizQuestion() {
  clearTimers();
  isPaused = false;
  isAnswered = false;
  const item = quizQueue[currentQuizIdx];
  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  saveProgress(progKey, { seen: true });

  document.getElementById('quiz-progress').innerText = `ข้อที่ ${currentQuizIdx + 1} / ${quizQueue.length}`;
  document.getElementById('quiz-qno').innerText = `ข้อ ${item.no || item.rowIndex}`;
  document.getElementById('quiz-question').innerText = item.question;

  detectReferenceChips(item.question);

  // สร้างปุ่มตัวเลือก ก - ง (เรียงลำดับตามชีต ไม่สลับ)
  const choicesEl = document.getElementById('quiz-choices');
  choicesEl.innerHTML = '';
  const correctKey = normalizeChoiceKey(item.correct);

  CHOICE_KEYS.forEach(k => {
    const text = item.choices[k];
    if (!text) return;

    const btn = document.createElement('button');
    btn.className = 'choice-btn';
    btn.dataset.choiceKey = k;
    btn.innerHTML = `<span class="choice-prefix">${k}.</span><span>${text}</span>`;

    if (quizConfig.level === '1') {
      // ระดับ 1: ไฮไลต์สีเขียวที่ข้อถูกตั้งแต่ต้น และล็อกการกดเลือก
      btn.disabled = true;
      if (k === correctKey) btn.classList.add('is-correct');
    } else {
      // ระดับ 2 และ 3: กดเลือกตอบได้ทันที
      btn.onclick = () => handleChoiceSelect(k);
    }
    choicesEl.appendChild(btn);
  });

  const speakAnsBtn = document.getElementById('btn-speak-ans');
  const timerEl = document.getElementById('quiz-timer');
  const pauseBtn = document.getElementById('btn-pause-timer');

  if (quizConfig.level === '1') {
    speakAnsBtn.classList.remove('hidden');
    timerEl.classList.add('hidden');
    pauseBtn.classList.add('hidden');
    if (quizConfig.tts) {
      speak(`ข้อ ${item.no} ${item.question} ... ${buildSmartAnswerSpeech(item)}`);
    }
  } else if (quizConfig.level === '2') {
    speakAnsBtn.classList.add('hidden');
    timerEl.classList.remove('hidden');
    pauseBtn.classList.remove('hidden');
    pauseBtn.innerText = '⏸ พัก';
    if (quizConfig.tts) speak(`ข้อ ${item.no} ${item.question}`);
    startCountdown(quizConfig.delaySec, () => handleTimeOut());
  } else {
    // ระดับ 3
    speakAnsBtn.classList.add('hidden');
    timerEl.classList.add('hidden');
    pauseBtn.classList.add('hidden');
    if (quizConfig.tts) speak(`ข้อ ${item.no} ${item.question}`);
  }
}

async function handleChoiceSelect(selectedKey) {
  if (isAnswered) return;
  isAnswered = true;
  clearTimers();

  const item = quizQueue[currentQuizIdx];
  const correctKey = normalizeChoiceKey(item.correct);
  const isCorrect = selectedKey === correctKey;

  // เปลี่ยนสีตัวเลือกและล็อกปุ่ม
  document.querySelectorAll('#quiz-choices .choice-btn').forEach(btn => {
    btn.disabled = true;
    const k = btn.dataset.choiceKey;
    if (k === correctKey) btn.classList.add('is-correct');
    if (k === selectedKey && !isCorrect) btn.classList.add('is-wrong');
  });

  document.getElementById('btn-speak-ans').classList.remove('hidden');

  // บันทึกคะแนนและสถานะความจำ
  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  await saveProgress(progKey, { status: isCorrect ? 'correct' : 'wrong', seen: true });

  if (isCorrect) {
    sessionStats.correct++;
  } else {
    if (!sessionStats.wrongList.some(x => x.rowIndex === item.rowIndex)) {
      sessionStats.wrongList.push(item);
    }
  }

  // อ่านเสียงเฉลยข้อที่ถูก
  if (quizConfig.tts) {
    speak(buildSmartAnswerSpeech(item));
  }

  // ถ้าระดับ 2 หลังตอบแล้วรอ 15 วินาทีเพื่อไปข้อถัดไปอัตโนมัติ (กดข้ามเองหรือกดพักได้)
  if (quizConfig.level === '2') {
    startCountdown(15, () => nextQuestion());
  }
}

async function handleTimeOut() {
  if (isAnswered) return;
  isAnswered = true;

  const item = quizQueue[currentQuizIdx];
  const correctKey = normalizeChoiceKey(item.correct);

  document.querySelectorAll('#quiz-choices .choice-btn').forEach(btn => {
    btn.disabled = true;
    if (btn.dataset.choiceKey === correctKey) btn.classList.add('is-correct');
  });

  document.getElementById('btn-speak-ans').classList.remove('hidden');

  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  await saveProgress(progKey, { status: 'wrong', seen: true });
  if (!sessionStats.wrongList.some(x => x.rowIndex === item.rowIndex)) {
    sessionStats.wrongList.push(item);
  }

  if (quizConfig.tts) {
    speak(`หมดเวลา ... ${buildSmartAnswerSpeech(item)}`);
  }

  startCountdown(15, () => nextQuestion());
}

function startCountdown(seconds, onComplete) {
  timeRemaining = seconds;
  updateTimerDisplay();
  timerInterval = setInterval(() => {
    if (isPaused) return;
    timeRemaining--;
    updateTimerDisplay();
    if (timeRemaining <= 0) {
      clearTimers();
      onComplete();
    }
  }, 1000);
}

function updateTimerDisplay() {
  document.getElementById('quiz-timer').innerText = `⏱ ${timeRemaining} วิ`;
}

function togglePauseTimer() {
  isPaused = !isPaused;
  document.getElementById('btn-pause-timer').innerText = isPaused ? '▶ ต่อ' : '⏸ พัก';
}

function clearTimers() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
}

function nextQuestion() {
  if (currentQuizIdx + 1 < quizQueue.length) {
    currentQuizIdx++;
    renderQuizQuestion();
  } else {
    finishQuiz();
  }
}

function prevQuestion() {
  if (currentQuizIdx > 0) {
    currentQuizIdx--;
    renderQuizQuestion();
  }
}

function finishQuiz() {
  clearTimers();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  showScreen('summary');

  const statsEl = document.getElementById('summary-stats');
  const retryBtn = document.getElementById('btn-retry-wrong');

  if (quizConfig.level === '2' || quizConfig.level === '3') {
    statsEl.innerText = `ทำครบ ${quizQueue.length} ข้อ | ตอบถูก ${sessionStats.correct} ข้อ | ตอบผิด ${sessionStats.wrongList.length} ข้อ`;
    retryBtn.classList.toggle('hidden', sessionStats.wrongList.length === 0);
  } else {
    statsEl.innerText = `อ่านทบทวนครบทั้งหมด ${quizQueue.length} ข้อเรียบร้อยแล้วครับ`;
    retryBtn.classList.add('hidden');
  }
}

function retryWrongQuestions() {
  if (sessionStats.wrongList.length > 0) startQuiz([...sessionStats.wrongList]);
}

function exitQuiz() {
  if (confirm('ต้องการออกจากรอบติวนี้ใช่ไหมครับ?')) showScreen('setup');
}

function speakCurrentQuestion() {
  const item = quizQueue[currentQuizIdx];
  speak(`ข้อ ${item.no} ${item.question}`);
}

function speakCurrentAnswer() {
  const item = quizQueue[currentQuizIdx];
  speak(buildSmartAnswerSpeech(item));
}

async function saveProgress(key, patch) {
  const existing = userProgress[key] || { key, status: null, seen: false };
  const updated = { ...existing, ...patch };
  userProgress[key] = updated;
  await dbPut('progress', updated);
}

// ==================== 6. ตัวช่วยแง้มดูข้ออ้างอิง ====================
function detectReferenceChips(questionText) {
  const container = document.getElementById('ref-chips-container');
  container.innerHTML = '';
  const regex = /ข้อ\s*([๐-๙0-9]+)/g;
  const matches = [...questionText.matchAll(regex)];

  if (matches.length === 0) { container.classList.add('hidden'); return; }

  const uniqueNums = [...new Set(matches.map(m => m[1]))];
  uniqueNums.forEach(rawNum => {
    const arabicNum = thaiToArabic(rawNum);
    const btn = document.createElement('button');
    btn.className = 'btn-ref';
    btn.innerText = `🔍 แง้มดูข้อ ${rawNum}`;
    btn.onclick = () => openRefModalByNo(arabicNum);
    container.appendChild(btn);
  });
  container.classList.remove('hidden');
}

function openRefModalByNo(targetArabicNo) {
  let found = currentSubjectItems.find(i => thaiToArabic(i.no) === String(targetArabicNo));
  if (!found) {
    const idx = parseInt(targetArabicNo) - 1;
    found = currentSubjectItems[idx] || currentSubjectItems[0];
  }
  modalRowIndex = found.rowIndex;
  renderModalContent();
  document.getElementById('ref-modal').classList.remove('hidden');
}

function navigateModalRow(delta) {
  const currentPos = currentSubjectItems.findIndex(i => i.rowIndex === modalRowIndex);
  const nextPos = currentPos + delta;
  if (nextPos >= 0 && nextPos < currentSubjectItems.length) {
    modalRowIndex = currentSubjectItems[nextPos].rowIndex;
    renderModalContent();
  }
}

function renderModalContent() {
  const item = currentSubjectItems.find(i => i.rowIndex === modalRowIndex);
  if (!item) return;
  const correctKey = normalizeChoiceKey(item.correct);

  document.getElementById('modal-ref-title').innerText = `ข้อที่ ${item.no} (แถวที่ ${item.rowIndex} ในชีต)`;
  document.getElementById('modal-ref-q').innerText = item.question;

  const choicesHtml = CHOICE_KEYS.map(k => {
    if (!item.choices[k]) return '';
    const isCorrect = k === correctKey;
    return `<div class="browse-choice ${isCorrect ? 'correct-highlight' : ''}">${k}. ${item.choices[k]}</div>`;
  }).join('');

  document.getElementById('modal-ref-choices').innerHTML = choicesHtml;
}

function closeRefModal() {
  document.getElementById('ref-modal').classList.add('hidden');
}

// ==================== 7. คลังข้อสอบครบเครื่อง (BROWSE) ====================
function onBrowseSubjectChange() {
  const idx = document.getElementById('browse-subject').value;
  const subj = allSubjects[idx];
  if (!subj) return;

  const cats = [...new Set(subj.items.map(i => i.category || 'ทั่วไป'))];
  const selCat = document.getElementById('browse-category');
  selCat.innerHTML = '<option value="all">ทุกหมวด</option>';
  cats.forEach(c => selCat.add(new Option(c, c)));

  document.getElementById('browse-start').value = 1;
  document.getElementById('browse-end').value = subj.items.length;
  resetBrowsePage();
}

function resetBrowsePage() {
  const filterMode = document.getElementById('browse-filter').value;
  document.getElementById('browse-range-box').classList.toggle('hidden', filterMode !== 'range');
  document.getElementById('btn-clear-wrong').classList.toggle('hidden', filterMode !== 'wrong');
  browsePage = 1;
  renderBrowseList();
}

function changeBrowsePage(delta) {
  browsePage += delta;
  if (browsePage < 1) browsePage = 1;
  renderBrowseList();
}

async function clearAllWrongHistory() {
  if (!confirm('ต้องการล้างประวัติข้อที่เคยตอบผิดทั้งหมดของวิชานี้ใช่ไหมครับ?')) return;
  const idx = document.getElementById('browse-subject').value;
  const subj = allSubjects[idx];
  if (!subj) return;

  for (const item of subj.items) {
    const key = `${subj.name}_${item.rowIndex}`;
    if (userProgress[key] && userProgress[key].status === 'wrong') {
      await saveProgress(key, { status: null });
    }
  }
  renderBrowseList();
}

function speakBrowseItem(rowIndex) {
  const idx = document.getElementById('browse-subject').value;
  const subj = allSubjects[idx];
  const item = subj.items.find(i => i.rowIndex === rowIndex);
  if (item) {
    speak(`ข้อ ${item.no} ${item.question} ... ${buildSmartAnswerSpeech(item)}`);
  }
}

function toggleRevealBrowseItem(elId) {
  const el = document.getElementById(elId);
  if (el) el.classList.toggle('hidden');
}

function renderBrowseList() {
  const subjIdx = document.getElementById('browse-subject').value;
  const subj = allSubjects[subjIdx];
  if (!subj) return;

  const catFilter = document.getElementById('browse-category').value;
  const filterMode = document.getElementById('browse-filter').value;
  const viewMode = document.getElementById('browse-view-mode').value;
  const rawQuery = document.getElementById('browse-search').value.trim().toLowerCase();
  const queryArabic = thaiToArabic(rawQuery);
  const queryThai = arabicToThai(rawQuery);

  const startRange = parseInt(document.getElementById('browse-start').value || '1');
  const endRange = parseInt(document.getElementById('browse-end').value || subj.items.length);

  let filtered = subj.items.filter(item => {
    if (catFilter !== 'all' && (item.category || 'ทั่วไป') !== catFilter) return false;

    const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
    if (filterMode === 'wrong' && p.status !== 'wrong') return false;
    if (filterMode === 'correct' && p.status !== 'correct') return false;
    if (filterMode === 'unseen' && p.seen) return false;
    if (filterMode === 'range') {
      const num = parseInt(thaiToArabic(item.no)) || item.rowIndex;
      if (num < startRange || num > endRange) return false;
    }

    if (rawQuery) {
      const choicesText = Object.values(item.choices).join(' ');
      const haystack = `${item.no} ${item.question} ${choicesText}`.toLowerCase();
      const haystackArabic = thaiToArabic(haystack);
      return haystack.includes(rawQuery) || haystack.includes(queryThai) || haystackArabic.includes(queryArabic);
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (browsePage > totalPages) browsePage = totalPages;

  const startIdx = (browsePage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

  document.getElementById('browse-info').innerText = `พบ ${filtered.length} ข้อ (แสดงหน้าที่ ${browsePage} จาก ${totalPages})`;
  document.getElementById('browse-page-label').innerText = `หน้า ${browsePage} / ${totalPages}`;

  const listEl = document.getElementById('browse-list');
  listEl.innerHTML = pageItems.map(item => {
    const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
    const statusIcon = p.status === 'wrong' ? '❌ ' : p.status === 'correct' ? '✅ ' : '';
    const correctKey = normalizeChoiceKey(item.correct);

    let choicesHtml = '';
    if (viewMode === 'only-correct') {
      choicesHtml = `<div class="browse-choice correct-highlight">✅ ${correctKey}. ${item.choices[correctKey] || ''}</div>`;
    } else if (viewMode === 'hide-highlight') {
      const allPlain = CHOICE_KEYS.map(k => item.choices[k] ? `<div class="browse-choice">${k}. ${item.choices[k]}</div>` : '').join('');
      choicesHtml = `
        ${allPlain}
        <div style="margin-top: 8px;">
          <button class="btn btn-outline btn-sm" onclick="toggleRevealBrowseItem('ans-rev-${item.rowIndex}')">👁 กดดูเฉลย</button>
          <div id="ans-rev-${item.rowIndex}" class="browse-choice correct-highlight hidden" style="margin-top: 6px;">
            ✅ เฉลย: ${correctKey}. ${item.choices[correctKey] || ''}
          </div>
        </div>
      `;
    } else {
      choicesHtml = CHOICE_KEYS.map(k => {
        if (!item.choices[k]) return '';
        const isCorrect = k === correctKey;
        return `<div class="browse-choice ${isCorrect ? 'correct-highlight' : ''}">${k}. ${item.choices[k]}</div>`;
      }).join('');
    }

    return `
      <div class="browse-item">
        <div class="browse-item-header">
          <span style="font-weight: 700; color: var(--accent-secondary);">
            ${statusIcon}ข้อที่ ${item.no} <small style="color: var(--text-muted); font-weight: 400;">(${item.category})</small>
          </span>
          <button class="btn btn-outline btn-sm" onclick="speakBrowseItem(${item.rowIndex})">🔊 ฟังข้อนี้</button>
        </div>
        <div class="q-text" style="font-size: 1.05rem; margin-bottom: 6px;">${item.question}</div>
        ${choicesHtml}
      </div>
    `;
  }).join('');
}

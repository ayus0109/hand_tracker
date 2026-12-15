/**
 * AirScribe 2.0 — Interactive AI Gesture Virtual Whiteboard
 * Next-generation touchless computer vision engine with MediaPipe Hands,
 * Bézier spline ink smoothing, live VFX particle engine, laser wand trails,
 * 5-finger telemetry sensors, and tactile Web Audio feedback.
 */

// =========================================================
// Configuration & Application State
// =========================================================
const CONFIG = {
  dwellTimeMs: 400,
  pinchThresholdNorm: 0.052,
  maxHistoryStates: 30,
  wandFadeDurationMs: 1200,
  particleMaxCount: 160,
};

const STATE = {
  tool: 'pen', // 'pen', 'highlighter', 'eraser', 'line', 'rectangle', 'circle', 'arrow', 'laser', 'spotlight'
  color: '#3B5BFD', // Royal Indigo default
  size: 8,
  eraserRadius: 36,
  canvasMode: 'camera', // 'camera', 'whiteboard', 'blackboard', 'blueprint'
  gridMode: 'none',     // 'none', 'dots', 'graph', 'blueprint'
  soundEnabled: localStorage.getItem('airscribe_audio') !== 'false',

  // Coordinate smoothing & path tracking
  rawIndexTip: null,
  smoothIndexTip: null,
  prevPoint: null,
  currentStrokePoints: [], // for Bézier smoothing
  shapeStartPoint: null,
  isDrawingShape: false,

  // Gesture State
  currentGesture: 'NONE', // 'DRAW', 'SELECT', 'ERASER', 'PINCH', 'FIST'
  fingersUp: [false, false, false, false, false], // [Thumb, Index, Middle, Ring, Pinky]

  // Dwell timer
  hoveredElement: null,
  hoverStartTime: null,
  dwellProgress: 0,

  // Presenter tools
  laserPoints: [],
  pinchToDraw: false,
  mousePoint: null,

  // History Stack
  undoStack: [],
  redoStack: [],
  strokeInProgress: false,

  // Performance Telemetry
  fps: 0,
  fpsStart: 0,
  fpsFrames: 0,
  cameraActive: false,
};

// VFX Collections
const wandTrails = []; // array of { points: [{x,y}], color, size, bornAt }
const particles = [];  // array of { x, y, vx, vy, size, color, alpha, life, maxLife }

// =========================================================
// DOM Element References
// =========================================================
const videoElement = document.getElementById('webcamVideo');
const gridCanvas = document.getElementById('gridCanvas');
const drawingCanvas = document.getElementById('drawingCanvas');
const previewCanvas = document.getElementById('previewCanvas');
const particleCanvas = document.getElementById('particleCanvas');
const pipCanvas = document.getElementById('pipCanvas');

const gridCtx = gridCanvas.getContext('2d');
const drawCtx = drawingCanvas.getContext('2d');
const previewCtx = previewCanvas.getContext('2d');
const particleCtx = particleCanvas.getContext('2d');
const pipCtx = pipCanvas.getContext('2d');

const virtualCursor = document.getElementById('virtualCursor');
const cursorDot = document.getElementById('cursorDot');
const cursorGlow = document.getElementById('cursorGlow');
const cursorBadge = document.getElementById('cursorBadge');
const cursorEraserRing = document.getElementById('cursorEraserRing');
const dwellFillCircle = document.getElementById('dwellFillCircle');

const toolbarWrapper = document.getElementById('toolbarWrapper');
const collapsedCapsule = document.getElementById('collapsedCapsule');
const capsuleToolLabel = document.getElementById('capsuleToolLabel');
const capsuleColorDot = document.getElementById('capsuleColorDot');
const sizePreviewDot = document.getElementById('sizePreviewDot');
const customColorInput = document.getElementById('customColorInput');

const hudGestureMode = document.getElementById('hudGestureMode');
const gestureBadgeDot = document.getElementById('gestureBadgeDot');
const hudTool = document.getElementById('hudTool');
const hudFps = document.getElementById('hudFps');
const toastBanner = document.getElementById('toastBanner');
const toastMessage = document.getElementById('toastMessage');
const toastIcon = document.getElementById('toastIcon');
const pipContainer = document.getElementById('pipContainer');
const themeModeLabel = document.getElementById('themeModeLabel');

// Finger telemetry nodes
const fingerNodes = {
  thumb: document.getElementById('fnThumb'),
  index: document.getElementById('fnIndex'),
  middle: document.getElementById('fnMiddle'),
  ring: document.getElementById('fnRing'),
  pinky: document.getElementById('fnPinky'),
};

// Guide modal
const guideModalBackdrop = document.getElementById('guideModalBackdrop');
const btnOpenGuide = document.getElementById('btnOpenGuide');
const btnCloseGuide = document.getElementById('btnCloseGuide');
const btnDismissGuide = document.getElementById('btnDismissGuide');
let autoFix = true;
let inkGroup = null;
let recognitionTimer;
let pendingRead = null;
let handwritingWorker = null;
let handwritingJob = null;
let nextHandwritingId = 0;

// Audio icons
const iconAudioOn = document.getElementById('iconAudioOn');
const iconAudioMuted = document.getElementById('iconAudioMuted');

// =========================================================
// Synthesized Web Audio Engine (Sci-Fi Tactile SFX)
// =========================================================
let audioCtx = null;

function initAudio() {
  if (!audioCtx && window.AudioContext) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
}

function playSound(type = 'click') {
  if (!STATE.soundEnabled) return;
  try {
    initAudio();
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === 'click') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.04);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (type === 'pinch') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(1040, now + 0.08);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.1);
    } else if (type === 'clear') {
      // Futuristic sweep down
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(800, now);
      osc.frequency.exponentialRampToValueAtTime(120, now + 0.22);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.start(now);
      osc.stop(now + 0.24);
    } else if (type === 'success') {
      // Major chord chime
      [587.33, 739.99, 880, 1174.66].forEach((freq, idx) => {
        const subOsc = audioCtx.createOscillator();
        const subGain = audioCtx.createGain();
        subOsc.connect(subGain);
        subGain.connect(audioCtx.destination);
        subOsc.frequency.setValueAtTime(freq, now + idx * 0.04);
        subGain.gain.setValueAtTime(0.08, now + idx * 0.04);
        subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        subOsc.start(now + idx * 0.04);
        subOsc.stop(now + 0.35);
      });
    } else if (type === 'mode') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.08);
      gain.gain.setValueAtTime(0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.1);
    }
  } catch (err) {
    // Gracefully handle browser autoplay policies
  }
}

function updateAudioUI() {
  if (STATE.soundEnabled) {
    iconAudioOn.classList.remove('hidden');
    iconAudioMuted.classList.add('hidden');
  } else {
    iconAudioOn.classList.add('hidden');
    iconAudioMuted.classList.remove('hidden');
  }
  localStorage.setItem('airscribe_audio', STATE.soundEnabled ? 'true' : 'false');
}

// =========================================================
// Particle System Engine (VFX)
// =========================================================
function spawnParticles(x, y, count = 3, color = STATE.color, speed = 2.5) {
  for (let i = 0; i < count; i++) {
    if (particles.length >= CONFIG.particleMaxCount) {
      particles.shift();
    }
    const angle = Math.random() * Math.PI * 2;
    const vel = (Math.random() * 0.8 + 0.2) * speed;
    particles.push({
      x: x + (Math.random() - 0.5) * 8,
      y: y + (Math.random() - 0.5) * 8,
      vx: Math.cos(angle) * vel,
      vy: Math.sin(angle) * vel - 0.4, // gentle upward drift
      size: Math.random() * 3 + 1.5,
      color: color,
      alpha: 1.0,
      life: 0,
      maxLife: Math.floor(Math.random() * 20 + 15),
    });
  }
}

function updateAndRenderParticles() {
  particleCtx.clearRect(0, 0, particleCanvas.width, particleCanvas.height);
  if (particles.length === 0) return;

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life++;
    p.x += p.vx;
    p.y += p.vy;
    p.alpha = 1.0 - p.life / p.maxLife;

    if (p.life >= p.maxLife || p.alpha <= 0) {
      particles.splice(i, 1);
      continue;
    }

    particleCtx.save();
    particleCtx.globalAlpha = p.alpha;
    particleCtx.fillStyle = p.color;
    particleCtx.shadowColor = p.color;
    particleCtx.shadowBlur = 8;
    particleCtx.beginPath();
    particleCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    particleCtx.fill();
    particleCtx.restore();
  }
}

// =========================================================
// Presenter Tools (Laser Wand, Laser Pointer & Spotlight)
// =========================================================
function renderWandTrails(ctx) {
  if (wandTrails.length === 0) return;
  const now = performance.now();

  for (let i = wandTrails.length - 1; i >= 0; i--) {
    const trail = wandTrails[i];
    const age = now - trail.bornAt;
    if (age >= CONFIG.wandFadeDurationMs) {
      wandTrails.splice(i, 1);
      continue;
    }

    const progress = age / CONFIG.wandFadeDurationMs;
    const alpha = Math.max(0, 1.0 - progress);

    if (trail.points.length < 2) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = trail.color;
    ctx.shadowColor = trail.color;
    ctx.shadowBlur = 18;
    ctx.lineWidth = trail.size * (1.0 + (1.0 - alpha) * 0.5);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(trail.points[0].x, trail.points[0].y);
    for (let j = 1; j < trail.points.length; j++) {
      ctx.lineTo(trail.points[j].x, trail.points[j].y);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function renderLaser(ctx) {
  const now = performance.now();
  STATE.laserPoints = STATE.laserPoints.filter((pt) => now - pt.time <= CONFIG.wandFadeDurationMs);
  if (STATE.laserPoints.length < 2) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 1; i < STATE.laserPoints.length; i++) {
    const p1 = STATE.laserPoints[i - 1];
    const p2 = STATE.laserPoints[i];
    const age = now - p2.time;
    const progress = Math.max(0, 1.0 - age / CONFIG.wandFadeDurationMs);

    ctx.strokeStyle = `rgba(255, 30, 86, ${progress * 0.9})`;
    ctx.shadowColor = '#FF1E56';
    ctx.shadowBlur = 16;
    ctx.lineWidth = Math.max(2, STATE.size * 1.4 * progress);

    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Hot glowing core
    ctx.strokeStyle = `rgba(255, 230, 240, ${progress})`;
    ctx.lineWidth = Math.max(1, STATE.size * 0.5 * progress);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  // Laser tip point
  const tip = STATE.laserPoints[STATE.laserPoints.length - 1];
  ctx.fillStyle = '#FF1E56';
  ctx.shadowColor = '#FF1E56';
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 8, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function renderSpotlight(ctx) {
  if (STATE.tool !== 'spotlight') return;
  const pt = STATE.smoothIndexTip || STATE.mousePoint;
  if (!pt) return;

  const w = previewCanvas.width;
  const h = previewCanvas.height;
  const radius = 135;

  ctx.save();

  // Dark overlay mask
  ctx.fillStyle = 'rgba(3, 7, 18, 0.78)';
  ctx.fillRect(0, 0, w, h);

  // Cut out spotlight circle with soft feathered edge
  ctx.globalCompositeOperation = 'destination-out';
  const grad = ctx.createRadialGradient(pt.x, pt.y, radius * 0.65, pt.x, pt.y, radius);
  grad.addColorStop(0, 'rgba(0, 0, 0, 1)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
  ctx.fill();

  // Golden accent ring around spotlight
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = 'rgba(255, 215, 0, 0.85)';
  ctx.lineWidth = 2.5;
  ctx.shadowColor = '#FFD700';
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, radius - 2, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

// =========================================================
// Canvas Grid Background Renderer
// =========================================================
function renderGrid() {
  const w = gridCanvas.width;
  const h = gridCanvas.height;
  gridCtx.clearRect(0, 0, w, h);

  if (STATE.gridMode === 'none') return;

  gridCtx.save();

  if (STATE.gridMode === 'dots') {
    // Subtle cyber dots
    const step = 36;
    gridCtx.fillStyle = STATE.canvasMode === 'whiteboard' ? 'rgba(0,0,0,0.18)' : 'rgba(0, 240, 255, 0.22)';
    for (let x = step / 2; x < w; x += step) {
      for (let y = step / 2; y < h; y += step) {
        gridCtx.beginPath();
        gridCtx.arc(x, y, 1.4, 0, Math.PI * 2);
        gridCtx.fill();
      }
    }
  } else if (STATE.gridMode === 'graph') {
    // Math notebook graph lines
    const step = 32;
    gridCtx.strokeStyle = STATE.canvasMode === 'whiteboard' ? 'rgba(0,0,0,0.08)' : 'rgba(255, 255, 255, 0.08)';
    gridCtx.lineWidth = 1;
    gridCtx.beginPath();
    for (let x = 0; x < w; x += step) {
      gridCtx.moveTo(x, 0);
      gridCtx.lineTo(x, h);
    }
    for (let y = 0; y < h; y += step) {
      gridCtx.moveTo(0, y);
      gridCtx.lineTo(w, y);
    }
    gridCtx.stroke();
  } else if (STATE.gridMode === 'blueprint') {
    // Futuristic cyber blueprint grid with major/minor lines
    const minorStep = 24;
    const majorStep = minorStep * 4;

    gridCtx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
    gridCtx.lineWidth = 1;
    gridCtx.beginPath();
    for (let x = 0; x < w; x += minorStep) {
      gridCtx.moveTo(x, 0);
      gridCtx.lineTo(x, h);
    }
    for (let y = 0; y < h; y += minorStep) {
      gridCtx.moveTo(0, y);
      gridCtx.lineTo(w, y);
    }
    gridCtx.stroke();

    gridCtx.strokeStyle = 'rgba(0, 240, 255, 0.18)';
    gridCtx.lineWidth = 1.5;
    gridCtx.beginPath();
    for (let x = 0; x < w; x += majorStep) {
      gridCtx.moveTo(x, 0);
      gridCtx.lineTo(x, h);
    }
    for (let y = 0; y < h; y += majorStep) {
      gridCtx.moveTo(0, y);
      gridCtx.lineTo(w, y);
    }
    gridCtx.stroke();
  }

  gridCtx.restore();
}

// =========================================================
// Viewport Resizing
// =========================================================
function resizeCanvases() {
  resetRecognition();
  const w = window.innerWidth;
  const h = window.innerHeight;

  let tempCanvas = null;
  if (drawingCanvas.width > 0 && drawingCanvas.height > 0) {
    tempCanvas = document.createElement('canvas');
    tempCanvas.width = drawingCanvas.width;
    tempCanvas.height = drawingCanvas.height;
    tempCanvas.getContext('2d').drawImage(drawingCanvas, 0, 0);
  }

  [gridCanvas, drawingCanvas, previewCanvas, particleCanvas].forEach((c) => {
    c.width = w;
    c.height = h;
  });

  pipCanvas.width = 250;
  pipCanvas.height = 140;

  if (tempCanvas) {
    drawCtx.drawImage(tempCanvas, 0, 0);
  }

  renderGrid();
}
window.addEventListener('resize', resizeCanvases);
resizeCanvases();

// =========================================================
// Toast Notification Engine
// =========================================================
let toastTimeout = null;
function showToast(msg, icon = '✨', duration = 2400) {
  toastMessage.textContent = msg;
  toastIcon.textContent = icon;
  toastBanner.classList.add('show');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toastBanner.classList.remove('show');
  }, duration);
}

// =========================================================
// History Stack (Undo & Redo)
// =========================================================
function pushUndoState() {
  if (STATE.undoStack.length >= CONFIG.maxHistoryStates) {
    STATE.undoStack.shift();
  }
  const imgData = drawCtx.getImageData(0, 0, drawingCanvas.width, drawingCanvas.height);
  STATE.undoStack.push(imgData);
  STATE.redoStack = [];
}

function undo() {
  resetRecognition();
  if (STATE.undoStack.length === 0) {
    showToast('Nothing to undo', '⚠️');
    return;
  }
  const currData = drawCtx.getImageData(0, 0, drawingCanvas.width, drawingCanvas.height);
  STATE.redoStack.push(currData);
  const prevData = STATE.undoStack.pop();
  drawCtx.putImageData(prevData, 0, 0);
  playSound('click');
  showToast('Undo Stroke', '↩️');
}

function redo() {
  resetRecognition();
  if (STATE.redoStack.length === 0) {
    showToast('Nothing to redo', '⚠️');
    return;
  }
  const currData = drawCtx.getImageData(0, 0, drawingCanvas.width, drawingCanvas.height);
  STATE.undoStack.push(currData);
  const nextData = STATE.redoStack.pop();
  drawCtx.putImageData(nextData, 0, 0);
  playSound('click');
  showToast('Redo Stroke', '↪️');
}

function clearCanvas() {
  resetRecognition();
  pushUndoState();
  isMouseDown = false;
  resetStroke();
  drawCtx.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
  STATE.laserPoints = [];
  wandTrails.length = 0;
  particles.length = 0;
  previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
  particleCtx.clearRect(0, 0, particleCanvas.width, particleCanvas.height);
  playSound('clear');
  showToast('Canvas Cleared (Undo with Ctrl+Z)', '🧹');
}

// =========================================================
// Drawing Mechanics & Bézier Spline Interpolation
// =========================================================
function drawSmoothStrokeSegment(points, color, size, isHighlighter, isNeon) {
  if (points.length === 2) beginInk();
  if (points.length < 2) return;
  drawCtx.save();
  drawCtx.lineCap = 'round';
  drawCtx.lineJoin = 'round';

  if (isHighlighter) {
    drawCtx.globalAlpha = 0.35;
    drawCtx.strokeStyle = color;
    drawCtx.lineWidth = size * 2.5 + 4;
    drawCtx.shadowBlur = 0;
  } else if (isNeon) {
    drawCtx.globalAlpha = 1.0;
    drawCtx.strokeStyle = '#FFFFFF'; // core white light
    drawCtx.lineWidth = size;
    drawCtx.shadowColor = color;
    drawCtx.shadowBlur = Math.max(14, size * 2.4);
  } else {
    drawCtx.globalAlpha = 1.0;
    drawCtx.strokeStyle = color;
    drawCtx.lineWidth = size;
    drawCtx.shadowBlur = 0;
  }

  const p1 = points[points.length - 2];
  const p2 = points[points.length - 1];

  drawCtx.beginPath();
  if (points.length === 2 || STATE.strokeInProgress) {
    // Hand samples are already filtered. Draw through the newest fingertip
    // instead of leaving the ink half a frame behind the cursor.
    drawCtx.moveTo(p1.x, p1.y);
    drawCtx.lineTo(p2.x, p2.y);
  } else {
    const p0 = points[points.length - 3];
    const midPrevX = (p0.x + p1.x) / 2;
    const midPrevY = (p0.y + p1.y) / 2;
    const midCurrX = (p1.x + p2.x) / 2;
    const midCurrY = (p1.y + p2.y) / 2;
    drawCtx.moveTo(midPrevX, midPrevY);
    drawCtx.quadraticCurveTo(p1.x, p1.y, midCurrX, midCurrY);
  }
  drawCtx.stroke();

  // If neon, overlay color wash
  if (isNeon) {
    drawCtx.strokeStyle = color;
    drawCtx.lineWidth = size + 4;
    drawCtx.globalAlpha = 0.55;
    drawCtx.stroke();
  }

  drawCtx.restore();
}

function eraseAt(pt, radius) {
  resetRecognition();
  drawCtx.save();
  drawCtx.globalCompositeOperation = 'destination-out';
  drawCtx.beginPath();
  drawCtx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
  drawCtx.fill();
  drawCtx.restore();

  // Sparkle erasure smoke
  if (Math.random() < 0.4) {
    spawnParticles(pt.x, pt.y, 2, 'rgba(255, 51, 102, 0.7)', 1.5);
  }
}

function renderShape(ctx, start, end, tool, color, size, isPreview = false) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (isPreview) {
    ctx.setLineDash([8, 6]);
    ctx.globalAlpha = 0.85;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;

  if (tool === 'line') {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  } else if (tool === 'rectangle') {
    ctx.beginPath();
    ctx.strokeRect(start.x, start.y, dx, dy);
  } else if (tool === 'circle') {
    const radius = Math.hypot(dx, dy);
    if (radius > 2) {
      ctx.beginPath();
      ctx.arc(start.x, start.y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (tool === 'arrow') {
    const len = Math.hypot(dx, dy);
    if (len > 5) {
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();

      const headLen = Math.min(32, Math.max(14, size * 3));
      const angle = Math.atan2(dy, dx);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(
        end.x - headLen * Math.cos(angle - Math.PI / 6),
        end.y - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(
        end.x - headLen * Math.cos(angle + Math.PI / 6),
        end.y - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.stroke();
    }
  }

  ctx.restore();
}

function finishStroke() {
  if (STATE.isDrawingShape && STATE.shapeStartPoint && STATE.prevPoint) {
    resetRecognition();
    pushUndoState();
    renderShape(drawCtx, STATE.shapeStartPoint, STATE.prevPoint, STATE.tool, STATE.color, STATE.size, false);
    playSound('click');
  }
  if (autoFix && STATE.tool === 'pen' && STATE.currentStrokePoints.length > 1) {
    queueStroke(STATE.currentStrokePoints);
  }
  resetStroke();
}

function resetStroke() {
  STATE.isDrawingShape = false;
  STATE.shapeStartPoint = null;
  STATE.prevPoint = null;
  STATE.currentStrokePoints = [];
  STATE.strokeInProgress = false;
}

const fixButton = document.getElementById('btnRecognize');
const lettersButton = document.getElementById('btnLetters');
let lettersOnly = false;
function setLettersOnly(enabled) {
  lettersOnly = enabled;
  lettersButton.setAttribute('aria-pressed', String(enabled));
  lettersButton.classList.toggle('active', enabled);
}
lettersButton.addEventListener('click', () => {
  resetRecognition();
  if (!autoFix) fixButton.click();
  setLettersOnly(!lettersOnly);
  if (STATE.tool !== 'pen') document.getElementById('btnToolPen').click();
});
fixButton.addEventListener('click', () => {
  resetRecognition();
  autoFix = !autoFix;
  if (!autoFix) setLettersOnly(false);
  fixButton.setAttribute('aria-pressed', String(autoFix));
  fixButton.classList.toggle('active', autoFix);
});

function beginInk() {
  clearTimeout(recognitionTimer);
  pendingRead = null;
  if (handwritingJob) handwritingJob.obsolete = true;
}

function resetRecognition() {
  beginInk();
  inkGroup = null;
}

// Keep the snapshot from before the first letter, even across multiple pen lifts.
function queueStroke(points) {
  const pad = STATE.size / 2 + 2;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, Math.floor(x - pad));
    right = Math.max(right, Math.ceil(x + pad));
    top = Math.min(top, Math.floor(y - pad));
    bottom = Math.max(bottom, Math.ceil(y + pad));
  }
  const prev = inkGroup;
  // The two upright strokes of a large H can be farther apart than the
  // normal word gap. Keep both until the writer adds the crossbar.
  const stemHeight = prev ? Math.min(prev.bottom - prev.top, bottom - top) : 0;
  const parallelStems = stemHeight > 0 && Math.max(prev.right - prev.left, right - left) < .4 * stemHeight &&
    Math.abs(prev.top - top) < .25 * stemHeight && Math.abs(prev.bottom - bottom) < .25 * stemHeight;
  const gapX = prev?.incomplete ? 0 : parallelStems ? Math.max(64, stemHeight) : 64;
  const gapY = prev?.incomplete ? 0 : 30;
  let before = STATE.undoStack.at(-1);
  if (prev && prev.color === STATE.color && prev.size === STATE.size &&
      left <= prev.right + gapX && right >= prev.left - gapX &&
      top <= prev.bottom + gapY && bottom >= prev.top - gapY) {
    left = Math.min(prev.left, left);
    right = Math.max(prev.right, right);
    top = Math.min(prev.top, top);
    bottom = Math.max(prev.bottom, bottom);
    before = prev.before;
  }
  inkGroup = { left, top, right, bottom, before, color: STATE.color, size: STATE.size };
  recognitionTimer = setTimeout(correctInk, 1400);
}

function correctInk() {
  const group = inkGroup;
  inkGroup = null;
  if (!group?.before || group.before.width !== drawingCanvas.width || group.before.height !== drawingCanvas.height) return;
  const left = Math.max(0, group.left);
  const top = Math.max(0, group.top);
  const width = Math.min(drawingCanvas.width, group.right) - left;
  const height = Math.min(drawingCanvas.height, group.bottom) - top;
  if (Math.min(width, height) < 1 || Math.max(width, height) < 16) return;

  // Isolate just the newly drawn pixels. Older ink inside a loop must survive.
  const pixels = drawCtx.getImageData(left, top, width, height);
  const current = new Uint32Array(pixels.data.buffer);
  const prior = new Uint32Array(group.before.data.buffer);
  for (let y = 0; y < height; y++) {
    const row = (top + y) * group.before.width + left;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (current[i] === prior[row + x]) current[i] = 0;
    }
  }
  const ink = InkRecognition.extractInk(pixels);
  if (!ink || Math.max(ink.width, ink.height) < 16) return;
  const box = { ...group, x: left + ink.left, y: top + ink.top, w: ink.width, h: ink.height };
  const result = InkRecognition.classifyInk(ink, lettersOnly, group.size);
  if (result?.incomplete) {
    // Keep the original snapshot across a pause before the crossbar.
    inkGroup = { ...group, incomplete: true };
    recognitionTimer = setTimeout(() => { inkGroup = null; }, 5000);
    return;
  }
  if (result) return replaceInk(box, result.shape, result.word);
  if (location.protocol === 'file:') return;
  const request = { ink, box };
  if (handwritingJob) pendingRead = request;
  else startHandwriting(request);
}

// Centerline glyphs in a 70 × 100 box. Transform the path before stroking
// so a large letter keeps exactly the same pen width as a small one.
const letterPaths = {
  A: 'M0 100L35 0 70 100M14 60H56',
  B: 'M0 100V0H37C77 0 77 48 37 48H0M37 48C81 48 81 100 37 100H0',
  C: 'M68 14C50 -12 2 -3 2 50S50 112 68 86',
  D: 'M0 0V100H25C84 100 84 0 25 0Z',
  E: 'M70 0H0V100H70M0 49H56',
  F: 'M70 0H0V100M0 49H56',
  G: 'M68 14C50 -12 2 -3 2 50S49 108 68 88V54H40',
  H: 'M0 0V100M70 0V100M0 50H70',
  I: 'M35 0V100M10 0H60M10 100H60',
  J: 'M66 0V70C66 110 4 110 4 70',
  K: 'M0 0V100M68 0L0 59M26 36L70 100',
  L: 'M0 0V100H70',
  M: 'M0 100V0L35 65 70 0V100',
  N: 'M0 100V0L70 100V0',
  O: 'M35 0C-10 0 -10 100 35 100S80 0 35 0Z',
  P: 'M0 100V0H38C79 0 79 54 38 54H0',
  Q: 'M35 0C-10 0 -10 97 35 97S80 0 35 0ZM43 73L70 100',
  R: 'M0 100V0H38C79 0 79 54 38 54H0M35 54L70 100',
  S: 'M66 13C48 -10 4 -1 4 23C4 55 66 42 66 76C66 103 22 109 2 86',
  T: 'M0 0H70M35 0V100',
  U: 'M0 0V67C0 111 70 111 70 67V0',
  V: 'M0 0L35 100 70 0',
  W: 'M0 0L16 100 35 37 54 100 70 0',
  X: 'M0 0L70 100M70 0L0 100',
  Y: 'M0 0L35 51 70 0M35 51V100',
  Z: 'M0 0H70L0 100H70',
};

function replaceInk({ before, color, size, x, y, w, h, left, top, right, bottom }, shape, word) {
  pushUndoState();
  // Restore the padded stroke area, including faint pixels outside the thresholded mask.
  drawCtx.putImageData(before, 0, 0, left, top, right - left, bottom - top);
  drawCtx.save();
  drawCtx.translate(x + w / 2, y + h / 2);
  drawCtx.strokeStyle = drawCtx.fillStyle = color;
  drawCtx.lineWidth = size;
  drawCtx.lineJoin = drawCtx.lineCap = 'round';
  const a = Math.max(0, (w - size) / 2);
  const b = Math.max(0, (h - size) / 2);
  drawCtx.beginPath();
  if (word && Object.hasOwn(letterPaths, word)) {
    const path = new Path2D();
    const halfWidth = Math.min(a, .85 * b);
    path.addPath(new Path2D(letterPaths[word]),
      new DOMMatrix([halfWidth / 35, 0, 0, b / 50, -halfWidth, -b]));
    drawCtx.stroke(path);
  } else if (word) {
    drawCtx.font = '400 ' + Math.min(h, size * 11) + 'px Arial, sans-serif';
    drawCtx.textAlign = 'center';
    const metrics = drawCtx.measureText(word);
    const scale = Math.min(1, w / metrics.width, h / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent));
    drawCtx.scale(scale, scale);
    drawCtx.fillText(word, 0, (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
  } else if (shape.name === 'Arrow') {
    const position = p => ({ x: (2*p.x-1)*a, y: (2*p.y-1)*b });
    renderShape(drawCtx, position(shape.start), position(shape.end), 'arrow', color, size);
    drawCtx.restore();
    return;
  } else if (shape.name === 'Star') {
    for (let i = 0; i < 10; i++) {
      const angle = i * Math.PI / 5;
      const r = i % 2 ? .382 : 1;
      drawCtx.lineTo(a * r * Math.sin(angle) / Math.sin(2 * Math.PI / 5),
        b * (2 * (1 - r * Math.cos(angle)) / (1 + Math.cos(Math.PI / 5)) - 1));
    }
    drawCtx.closePath();
  } else if (shape.name === 'Circle or oval') {
    if (Math.max(a,b) <= 1.45 * Math.min(a,b)) drawCtx.arc(0, 0, Math.min(a,b), 0, 2 * Math.PI);
    else drawCtx.ellipse(0, 0, a, b, 0, 0, 2 * Math.PI);
  } else if (shape.name === 'Line') {
    const dy = shape.descending ? -b : b;
    drawCtx.moveTo(-a, -dy);
    drawCtx.lineTo(a, dy);
  } else if (shape.name === 'Rectangle') {
    drawCtx.rect(-a, -b, a * 2, b * 2);
  } else if (['Diamond', 'Pentagon', 'Hexagon'].includes(shape.name)) {
    const count = shape.corners.length;
    const vertices = Array.from({ length: count }, (_, i) => {
      const angle = 2 * Math.PI * i / count;
      return [Math.sin(angle), -Math.cos(angle)];
    });
    const xmax = Math.max(...vertices.map(p => p[0]));
    const ymax = Math.max(...vertices.map(p => p[1]));
    for (const [u, v] of vertices) drawCtx.lineTo(a * u / xmax, b * (2 * (v + 1) / (1 + ymax) - 1));
    drawCtx.closePath();
  } else {
    for (const [u, v] of shape.corners) drawCtx.lineTo((2*u-1)*a, (2*v-1)*b);
    drawCtx.closePath();
  }
  if (!word) drawCtx.stroke();
  drawCtx.restore();
}

function handleHandwritingResult({ id, status, text, failed, stage }) {
  const job = handwritingJob;
  if (!job || id !== job.id) return;
  clearTimeout(job.timer);
  if (status) {
    job.timer = setTimeout(() => handleHandwritingResult({ id, failed: true }), 75000);
    return;
  }

  handwritingJob = null;
  if (failed) {
    handwritingWorker?.terminate();
    handwritingWorker = null;
    if (!job.obsolete && !job.backup && stage !== 'reading') return startHandwriting(job.request, true);
  }
  if (!job.obsolete && !failed && text && /[a-z0-9]/i.test(text) && text.length <= 48) {
    replaceInk(job.request.box, null, text);
  }
  if (pendingRead) {
    const next = pendingRead;
    pendingRead = null;
    startHandwriting(next);
  }
}

function startHandwriting(request, backup = false) {
  const id = ++nextHandwritingId;
  handwritingJob = { id, request, backup };
  handleHandwritingResult({ id, status: '…' });
  try {
    if (!handwritingWorker) {
      const worker = new Worker('handwriting-worker.js?v=2', { type: 'module' });
      handwritingWorker = worker;
      worker.addEventListener('message', ({ data }) => handleHandwritingResult(data));
      const onFailure = () => {
        if (worker === handwritingWorker) {
          handleHandwritingResult({ id: handwritingJob?.id, failed: true, stage: 'worker' });
        }
      };
      worker.addEventListener('error', onFailure);
      worker.addEventListener('messageerror', onFailure);
    }
    const image = InkRecognition.handwritingImage(request.ink);
    handwritingWorker.postMessage({ id, image, backup }, [image.data.buffer]);
  } catch {
    handleHandwritingResult({ id, failed: true, stage: 'worker' });
  }
}

function togglePinchDraw() {
  STATE.pinchToDraw = !STATE.pinchToDraw;
  playSound('click');
  showToast(`Pinch-to-Draw: ${STATE.pinchToDraw ? 'ON' : 'OFF'}`, '🤏');
  updateHud();
}


// =========================================================
// Adaptive Landmark Smoothing (EMA)
// =========================================================
function smoothPoint(rawPoint) {
  STATE.smoothIndexTip = stabilizeTip(STATE.smoothIndexTip, rawPoint, innerWidth, innerHeight);
  return STATE.smoothIndexTip;
}

// =========================================================
// Gesture Recognition Engine & Telemetry
// =========================================================
function classifyGestures(landmarks) {
  // landmarks: 21 points
  const fingers = [false, false, false, false, false];

  // 1. Thumb extension test
  const thumbTip = landmarks[4];
  const pinkyMcp = landmarks[17];
  const thumbIp = landmarks[3];
  const wrist = landmarks[0];

  const distThumbPinky = Math.hypot(thumbTip.x - pinkyMcp.x, thumbTip.y - pinkyMcp.y);
  const distIpPinky = Math.hypot(thumbIp.x - pinkyMcp.x, thumbIp.y - pinkyMcp.y);
  if (distThumbPinky > distIpPinky * 1.15) {
    fingers[0] = true;
  }

  // 2. Index
  if (landmarks[8].y < landmarks[6].y && landmarks[8].y < landmarks[7].y) fingers[1] = true;
  // 3. Middle
  if (landmarks[12].y < landmarks[10].y && landmarks[12].y < landmarks[11].y) fingers[2] = true;
  // 4. Ring
  if (landmarks[16].y < landmarks[14].y && landmarks[16].y < landmarks[15].y) fingers[3] = true;
  // 5. Pinky
  if (landmarks[20].y < landmarks[18].y && landmarks[20].y < landmarks[19].y) fingers[4] = true;

  STATE.fingersUp = fingers;
  updateBiometricHUD(fingers);

  const [thumb, index, middle, ring, pinky] = fingers;
  const numExtended = fingers.filter(Boolean).length;

  const prediction = predictGesture(landmarks, videoElement.videoWidth || 640, videoElement.videoHeight || 360);
  if (prediction) {
    // Pinching is a continuous distance, separate from the learned static poses.
    const threshold = STATE.currentGesture === 'PINCH' ? .19 : .13;
    if (prediction.pinch < threshold && prediction.gesture !== 'FIST') return 'PINCH';
    // Require a clear open hand before allowing destructive erasure.
    if (prediction.gesture === 'ERASER') return prediction.confidence >= .9 ? 'ERASER' : 'NONE';
    return prediction.confidence >= .55 ? prediction.gesture : 'NONE';
  }

  // Pinch distance between index tip (8) and thumb tip (4)
  const pinchDist = Math.hypot(landmarks[8].x - landmarks[4].x, landmarks[8].y - landmarks[4].y);
  const isPinch = pinchDist < CONFIG.pinchThresholdNorm;

  if (isPinch) return 'PINCH';
  if (numExtended >= 4 || (index && middle && ring && !pinky)) return 'ERASER';
  if (index && middle && !ring && !pinky) return 'SELECT';
  if (index && !middle && !ring && !pinky) return 'DRAW';
  if (numExtended === 0) return 'FIST';

  return 'NONE';
}

function updateBiometricHUD(fingers) {
  fingerNodes.thumb.classList.toggle('active', fingers[0]);
  fingerNodes.index.classList.toggle('active', fingers[1]);
  fingerNodes.middle.classList.toggle('active', fingers[2]);
  fingerNodes.ring.classList.toggle('active', fingers[3]);
  fingerNodes.pinky.classList.toggle('active', fingers[4]);
}

// =========================================================
// UI Dwell & Pinch Hit-Testing Engine
// =========================================================
function checkToolbarHover(cursorPt, isPinching) {
  if (!cursorPt) {
    resetDwell();
    return null;
  }

  const el = document.elementFromPoint(cursorPt.x, cursorPt.y);
  const targetBtn = el ? el.closest('.tool-btn, .color-swatch, .size-btn, .action-btn, .color-picker-label') : null;

  if (!targetBtn) {
    resetDwell();
    return null;
  }

  const now = performance.now();
  if (STATE.hoveredElement !== targetBtn) {
    STATE.hoveredElement = targetBtn;
    STATE.hoverStartTime = now;
    STATE.dwellProgress = 0;
  }
  // A held gesture may span many frames. Fire only once until the pointer leaves.
  if (STATE.dwellProgress === 1) return targetBtn;

  const elapsed = now - STATE.hoverStartTime;
  STATE.dwellProgress = isPinching ? 1 : Math.min(1.0, elapsed / CONFIG.dwellTimeMs);

  const circumference = 2 * Math.PI * 20; // ~125.6
  const offset = circumference * (1.0 - STATE.dwellProgress);
  dwellFillCircle.style.strokeDashoffset = offset;

  if (STATE.dwellProgress === 1) triggerButtonAction(targetBtn);

  return targetBtn;
}

function resetDwell() {
  STATE.hoveredElement = null;
  STATE.hoverStartTime = null;
  STATE.dwellProgress = 0;
  dwellFillCircle.style.strokeDashoffset = '125.6';
}

function triggerButtonAction(btn) {
  playSound('pinch');
  spawnParticles(cursorDot.getBoundingClientRect().left, cursorDot.getBoundingClientRect().top, 6, STATE.color);
  btn.click();
}

// =========================================================
// Interactive Controls & Toolbar Handlers
// =========================================================
// Tool Switching (only for buttons with data-tool)
document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!btn.dataset.tool) return;
    document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    finishStroke();
    STATE.tool = btn.dataset.tool;
    playSound('click');
    showToast(`Tool: ${btn.dataset.tool.toUpperCase()}`, '🎨');
    updateHud();
    updateCapsule();
  });
});

// Color Selection
document.querySelectorAll('.color-swatch').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.color-swatch').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    setColor(btn.dataset.color, btn.dataset.tooltip || 'Color');
  });
});

// HTML5 Custom Color Picker
customColorInput.addEventListener('input', (e) => {
  document.querySelectorAll('.color-swatch').forEach((b) => b.classList.remove('active'));
  setColor(e.target.value, 'Custom Color');
});

function setColor(hex, label = 'Color') {
  STATE.color = hex;
  cursorDot.style.background = STATE.color;
  cursorDot.style.boxShadow = `0 0 14px ${STATE.color}`;
  cursorGlow.style.background = `radial-gradient(circle, ${STATE.color}77 0%, transparent 70%)`;
  sizePreviewDot.style.background = STATE.color;
  capsuleColorDot.style.background = STATE.color;
  playSound('click');
  showToast(`Color: ${label}`, '🎨');
  updateHud();
}

// Brush Size Selection
document.querySelectorAll('.size-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    STATE.size = parseInt(btn.dataset.size, 10);
    sizePreviewDot.style.width = `${Math.min(20, Math.max(4, STATE.size))}px`;
    sizePreviewDot.style.height = `${Math.min(20, Math.max(4, STATE.size))}px`;
    playSound('click');
    showToast(`Brush Size: ${STATE.size}px`, '🖌️');
    updateHud();
  });
});

// History & Clear
document.getElementById('btnUndo').addEventListener('click', undo);
document.getElementById('btnRedo').addEventListener('click', redo);
document.getElementById('btnClear').addEventListener('click', clearCanvas);

// Background Mode Switcher
document.getElementById('btnThemeMode').addEventListener('click', () => {
  const modes = ['camera', 'whiteboard', 'blackboard', 'blueprint'];
  const labels = {
    camera: 'AR Cam',
    whiteboard: 'Whiteboard',
    blackboard: 'Blackboard',
    blueprint: 'Blueprint',
  };
  const nextIdx = (modes.indexOf(STATE.canvasMode) + 1) % modes.length;
  STATE.canvasMode = modes[nextIdx];

  document.body.className = `mode-${STATE.canvasMode}`;
  themeModeLabel.textContent = labels[STATE.canvasMode];
  pipContainer.style.display = STATE.canvasMode === 'camera' ? 'none' : 'block';
  renderGrid();
  playSound('mode');
  showToast(`Theme: ${labels[STATE.canvasMode]}`, '🌌');
});

// Grid Toggle
document.getElementById('btnToggleGrid').addEventListener('click', () => {
  const gridCycle = ['none', 'dots', 'graph', 'blueprint'];
  const nextIdx = (gridCycle.indexOf(STATE.gridMode) + 1) % gridCycle.length;
  STATE.gridMode = gridCycle[nextIdx];
  renderGrid();
  playSound('click');
  showToast(`Grid: ${STATE.gridMode.toUpperCase()}`, '📐');
});

// Sound Toggle
document.getElementById('btnToggleAudio').addEventListener('click', () => {
  STATE.soundEnabled = !STATE.soundEnabled;
  updateAudioUI();
  if (STATE.soundEnabled) playSound('click');
  showToast(STATE.soundEnabled ? 'Audio FX Enabled' : 'Audio FX Muted', STATE.soundEnabled ? '🔔' : '🔕');
});
updateAudioUI();

// Fullscreen
document.getElementById('btnFullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
    showToast('Fullscreen Mode', '⛶');
  } else {
    document.exitFullscreen().catch(() => {});
    showToast('Exited Fullscreen', '⛶');
  }
});

// Toolbar Minimizer / Collapser
document.getElementById('btnCollapseToolbar').addEventListener('click', () => {
  toolbarWrapper.classList.add('collapsed');
  playSound('click');
  showToast('Dock Minimized (Click Capsule to Restore)', '📦');
});
document.getElementById('btnExpandToolbar').addEventListener('click', () => {
  toolbarWrapper.classList.remove('collapsed');
  playSound('click');
});
collapsedCapsule.addEventListener('click', () => {
  toolbarWrapper.classList.remove('collapsed');
  playSound('click');
});

function updateCapsule() {
  capsuleToolLabel.textContent = STATE.tool;
}

// Exports
document.getElementById('btnExportPng').addEventListener('click', () => exportImage('png'));
document.getElementById('btnExportPdf').addEventListener('click', () => exportPdf());
document.getElementById('btnCopyClipboard').addEventListener('click', copyCanvasToClipboard);

// Guide Modal Handlers
btnOpenGuide.addEventListener('click', () => {
  guideModalBackdrop.classList.add('open');
  playSound('click');
});
btnCloseGuide.addEventListener('click', () => {
  guideModalBackdrop.classList.remove('open');
});
btnDismissGuide.addEventListener('click', () => {
  guideModalBackdrop.classList.remove('open');
});
guideModalBackdrop.addEventListener('click', (e) => {
  if (e.target === guideModalBackdrop) {
    guideModalBackdrop.classList.remove('open');
  }
});

// PiP Toggle
document.getElementById('btnPipToggle').addEventListener('click', () => {
  const body = document.getElementById('pipBody');
  body.style.display = body.style.display === 'none' ? 'block' : 'none';
  playSound('click');
});

function updateHud() {
  const pinchStr = STATE.pinchToDraw ? ' | PINCH-DRAW' : '';
  const toolLabel = `${STATE.tool.toUpperCase()} (${STATE.size}px)${pinchStr}`;
  if (hudTool.textContent === toolLabel && hudGestureMode.textContent === STATE.currentGesture) return;
  hudTool.textContent = toolLabel;
  hudGestureMode.textContent = STATE.currentGesture;

  const gestureColors = {
    DRAW: '#10B981',
    SELECT: '#00F0FF',
    PINCH: '#A855F7',
    ERASER: '#FF3366',
    FIST: '#64748B',
    NONE: '#475569',
  };
  const color = gestureColors[STATE.currentGesture] || '#00F0FF';
  gestureBadgeDot.style.background = color;
  gestureBadgeDot.style.boxShadow = `0 0 8px ${color}`;

  // Highlight pill in bottom gesture helper
  document.querySelectorAll('.helper-pill').forEach((pill) => {
    pill.classList.toggle('highlight', pill.dataset.gesture === STATE.currentGesture);
  });
}

// =========================================================
// Image, PDF & Clipboard Export Suite
// =========================================================
function getExportCanvas() {
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = drawingCanvas.width;
  exportCanvas.height = drawingCanvas.height;
  const ctx = exportCanvas.getContext('2d');

  if (STATE.canvasMode === 'whiteboard') {
    ctx.fillStyle = '#FFFFFF';
  } else if (STATE.canvasMode === 'blackboard') {
    ctx.fillStyle = '#0B101E';
  } else if (STATE.canvasMode === 'blueprint') {
    ctx.fillStyle = '#041026';
  } else {
    // In AR camera mode, default to sleek dark background
    ctx.fillStyle = '#030712';
  }
  ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

  // Draw grid if active
  if (STATE.gridMode !== 'none') {
    ctx.drawImage(gridCanvas, 0, 0);
  }

  // Draw digital ink
  ctx.drawImage(drawingCanvas, 0, 0);

  return exportCanvas;
}

function exportImage(format = 'png') {
  const exportCanvas = getExportCanvas();
  const timestamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
  const filename = `AirScribe_Note_${timestamp}.${format}`;
  const link = document.createElement('a');
  link.download = filename;
  link.href = exportCanvas.toDataURL(`image/${format}`, 0.95);
  link.click();
  playSound('success');
  showToast(`Downloaded ${filename}`, '📥');
}

function exportPdf() {
  if (!window.jspdf) {
    showToast('PDF generator loading...', '⏳');
    return;
  }
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({
    orientation: drawingCanvas.width > drawingCanvas.height ? 'landscape' : 'portrait',
    unit: 'px',
    format: [drawingCanvas.width, drawingCanvas.height],
  });

  const exportCanvas = getExportCanvas();
  const imgData = exportCanvas.toDataURL('image/jpeg', 0.95);
  pdf.addImage(imgData, 'JPEG', 0, 0, drawingCanvas.width, drawingCanvas.height);

  const timestamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
  const filename = `AirScribe_Note_${timestamp}.pdf`;
  pdf.save(filename);
  playSound('success');
  showToast(`Exported ${filename}`, '📄');
}

async function copyCanvasToClipboard() {
  const exportCanvas = getExportCanvas();
  try {
    exportCanvas.toBlob(async (blob) => {
      if (!blob) throw new Error('Blob creation failed');
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob })
      ]);
      playSound('success');
      showToast('Copied Note to Clipboard!', '📋');
    });
  } catch (err) {
    showToast('Clipboard copy not supported by browser', '⚠️');
  }
}

// =========================================================
// Skeleton Drawing on PiP Viewport
// =========================================================
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

function drawSkeleton(ctx, landmarks, w, h) {
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.85)';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';

  HAND_CONNECTIONS.forEach(([i, j]) => {
    ctx.beginPath();
    ctx.moveTo((1.0 - landmarks[i].x) * w, landmarks[i].y * h);
    ctx.lineTo((1.0 - landmarks[j].x) * w, landmarks[j].y * h);
    ctx.stroke();
  });

  landmarks.forEach((lm, idx) => {
    ctx.fillStyle = idx === 8 ? '#FF007A' : (idx === 4 ? '#FFB800' : '#FFFFFF');
    ctx.beginPath();
    ctx.arc((1.0 - lm.x) * w, lm.y * h, idx === 8 ? 4.5 : 2.5, 0, Math.PI * 2);
    ctx.fill();
  });
}

// =========================================================
// Composite Animation Loop (Particles, Wand, Laser, Spotlight)
// =========================================================
let previewDirty = false;
function mainVfxLoop() {
  requestAnimationFrame(mainVfxLoop);
  if (particles.length) updateAndRenderParticles();
  const active = STATE.isDrawingShape || wandTrails.length || STATE.laserPoints.length || STATE.tool === 'spotlight';
  if (!active && !previewDirty) return;
  previewDirty = active;

  // Fresh clear of dynamic preview canvas each frame
  previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);

  // 1. Ghost shape drag preview (if drawing shape)
  if (STATE.isDrawingShape && STATE.shapeStartPoint && STATE.prevPoint) {
    renderShape(previewCtx, STATE.shapeStartPoint, STATE.prevPoint, STATE.tool, STATE.color, STATE.size, true);
  }

  // 2. Laser Wand decaying trails
  renderWandTrails(previewCtx);

  // 3. Laser Pointer dynamic fading trail
  renderLaser(previewCtx);

  // 4. Spotlight aperture overlay
  renderSpotlight(previewCtx);

}
requestAnimationFrame(mainVfxLoop);

// =========================================================
// Frame Processing & MediaPipe Results
// =========================================================
function moveCursor(point) {
  virtualCursor.style.transform = `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%)`;
}

function onHandResults(results) {
  if (results.motionTip) {
    // Optical tracking may continue an existing stroke, never start one,
    // activate a button, erase ink, or change the gesture.
    if (isMouseDown || !['DRAW','SELECT','PINCH'].includes(STATE.currentGesture)) return;
    const tip = results.motionTip;
    const point = smoothPoint({ x: (1 - tip.x) * innerWidth, y: tip.y * innerHeight });
    if (point === STATE.prevPoint) return;
    moveCursor(point);
    if (point.y >= 95 && STATE.tool === 'pen' && STATE.strokeInProgress &&
        (STATE.currentGesture === 'DRAW' || (STATE.pinchToDraw && STATE.currentGesture === 'PINCH'))) {
      STATE.currentStrokePoints.push(point);
      drawSmoothStrokeSegment(STATE.currentStrokePoints, STATE.color, STATE.size, false, false);
      STATE.prevPoint = point;
    }
    return;
  }
  const now = performance.now();
  if (!STATE.fpsStart || now - STATE.fpsStart > 2000) {
    STATE.fpsStart = now;
    STATE.fpsFrames = 0;
  } else {
    STATE.fpsFrames++;
  }
  if (now - STATE.fpsStart >= 500) {
    STATE.fps = Math.round(STATE.fpsFrames * 1000 / (now - STATE.fpsStart));
    hudFps.textContent = `${STATE.fps} FPS`;
    STATE.fpsStart = now;
    STATE.fpsFrames = 0;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;

  // The mirrored video is composited directly by the browser.
  const showPip = pipContainer.style.display !== 'none';
  if (showPip) {
    pipCtx.save();
    pipCtx.translate(pipCanvas.width, 0);
    pipCtx.scale(-1, 1);
    pipCtx.drawImage(results.image, 0, 0, pipCanvas.width, pipCanvas.height);
    pipCtx.restore();
  }

  if (!results.multiHandLandmarks || results.multiHandLandmarks.length === 0) {
    STATE.smoothIndexTip = null;
    virtualCursor.classList.remove('visible');
    resetDwell();
    if (!isMouseDown) finishStroke();
    STATE.currentGesture = 'NONE';
    updateBiometricHUD([false, false, false, false, false]);
    updateHud();
    return;
  }

  // Extract Primary Hand
  const lms = results.multiHandLandmarks[0];
  if (showPip) drawSkeleton(pipCtx, lms, pipCanvas.width, pipCanvas.height);

  const tip = results.trackedTip || lms[8];
  const rawX = (1.0 - tip.x) * w;
  const rawY = tip.y * h;
  const rawTip = { x: rawX, y: rawY };

  // Classify Gesture
  const previousGesture = STATE.currentGesture;
  const gesture = classifyGestures(lms);
  STATE.currentGesture = gesture;
  updateHud();

  const smoothed = smoothPoint(rawTip);

  // Position Virtual Reticle
  moveCursor(smoothed);
  virtualCursor.classList.add('visible');

  // Reticle Eraser Ring
  virtualCursor.classList.toggle('eraser-mode', (gesture === 'ERASER' || STATE.tool === 'eraser'));

  const badgeMap = {
    DRAW: '✍️',
    SELECT: '✌️',
    ERASER: '🧹',
    PINCH: '🤏',
    FIST: '✊',
    NONE: '✋',
  };
  if (gesture !== previousGesture) cursorBadge.textContent = badgeMap[gesture] || '✋';

  // 3. Test Toolbar Interaction
  if (isMouseDown) return;

  const inToolbarArea = smoothed.y < 95;
  if (inToolbarArea) {
    finishStroke();
    if (gesture === 'SELECT' || gesture === 'PINCH') checkToolbarHover(smoothed, gesture === 'PINCH');
    else resetDwell();
    return;
  }
  if (STATE.hoveredElement) resetDwell();

  // 4. Drawing & Eraser Mechanics
  if (gesture === 'ERASER' || STATE.tool === 'eraser') {
    if (!STATE.strokeInProgress) {
      pushUndoState();
      STATE.strokeInProgress = true;
    }
    const r = gesture === 'ERASER' ? STATE.eraserRadius * 2 : STATE.eraserRadius;
    eraseAt(smoothed, r);
    STATE.prevPoint = smoothed;
    return;
  }

  // Laser Pointer Tool (Presenter Mode - tracks active laser trail)
  if (STATE.tool === 'laser') {
    if (gesture === 'DRAW' || gesture === 'SELECT' || (STATE.pinchToDraw && gesture === 'PINCH')) {
      STATE.laserPoints.push({ x: smoothed.x, y: smoothed.y, time: performance.now() });
      if (Math.random() < 0.35) {
        spawnParticles(smoothed.x, smoothed.y, 1, '#FF1E56', 1.5);
      }
    }
    STATE.prevPoint = smoothed;
    return;
  }

  // Spotlight Mode Tool (Presenter Mode - spotlight follows cursor)
  if (STATE.tool === 'spotlight') {
    STATE.prevPoint = smoothed;
    return;
  }

  const isDrawingActive = (gesture === 'DRAW' || (STATE.pinchToDraw && gesture === 'PINCH'));

  if (isDrawingActive) {
    // Continuous Freehand Ink / Neon / Highlighter / Laser Wand
    if (['pen', 'neon', 'wand', 'highlighter'].includes(STATE.tool)) {
      if (STATE.strokeInProgress && STATE.prevPoint === smoothed && STATE.tool !== 'wand') return;
      if (!STATE.strokeInProgress) {
        pushUndoState();
        STATE.strokeInProgress = true;
        STATE.currentStrokePoints = [smoothed];
      }

      if (!STATE.prevPoint) STATE.prevPoint = smoothed;

      STATE.currentStrokePoints.push(smoothed);

      if (STATE.tool === 'wand') {
        // Laser wand records fading trail segment
        wandTrails.push({
          points: [STATE.prevPoint, smoothed],
          color: STATE.color,
          size: STATE.size * 1.5,
          bornAt: performance.now(),
        });
        spawnParticles(smoothed.x, smoothed.y, 1, STATE.color, 1.2);
      } else {
        drawSmoothStrokeSegment(
          STATE.currentStrokePoints,
          STATE.color,
          STATE.size,
          STATE.tool === 'highlighter',
          STATE.tool === 'neon'
        );
        // Subtle cyber sparkle trail
        if (STATE.tool === 'neon') {
          spawnParticles(smoothed.x, smoothed.y, 2, STATE.color, 2);
        } else if (Math.random() < 0.25) {
          spawnParticles(smoothed.x, smoothed.y, 1, STATE.color, 1);
        }
      }

      STATE.prevPoint = smoothed;
    }
    // Shape Drag Previews
    else if (['line', 'rectangle', 'circle', 'arrow'].includes(STATE.tool)) {
      if (!STATE.isDrawingShape) {
        STATE.shapeStartPoint = smoothed;
        STATE.isDrawingShape = true;
      }
      STATE.prevPoint = smoothed;
    }
  } else {
    finishStroke();
  }
}

// =========================================================
// Keyboard Hotkeys Engine
// =========================================================
window.addEventListener('keydown', (e) => {
  // If dialog is open and Escape pressed, close it
  if (e.key === 'Escape' && guideModalBackdrop.classList.contains('open')) {
    guideModalBackdrop.classList.remove('open');
    return;
  }

  if (e.ctrlKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
  } else if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
    clearCanvas();
  } else if (e.key.toLowerCase() === 's') {
    exportImage('png');
  } else if (e.key.toLowerCase() === 'p') {
    exportPdf();
  } else if (e.key.toLowerCase() === 'm') {
    document.getElementById('btnThemeMode').click();
  } else if (e.key.toLowerCase() === 'g') {
    document.getElementById('btnToggleGrid').click();
  } else if (e.key.toLowerCase() === 'u') {
    document.getElementById('btnToggleAudio').click();
  } else if (e.key.toLowerCase() === 't') {
    togglePinchDraw();
  } else if (e.key === '?') {
    btnOpenGuide.click();
  } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'b') {
    document.getElementById('btnRecognize').click();
  } else if (e.key.toLowerCase() === 'd') {
    document.getElementById('btnToolPen').click();
  } else if (e.key.toLowerCase() === 'n') {
    const btnNeon = document.getElementById('btnToolNeon');
    if (btnNeon) btnNeon.click();
  } else if (e.key.toLowerCase() === 'v') {
    const btnWand = document.getElementById('btnToolWand');
    if (btnWand) btnWand.click();
  } else if (e.key.toLowerCase() === 'k') {
    const btnLaser = document.getElementById('btnToolLaser');
    if (btnLaser) btnLaser.click();
  } else if (e.key.toLowerCase() === 'j') {
    const btnSpot = document.getElementById('btnToolSpotlight');
    if (btnSpot) btnSpot.click();
  } else if (e.key.toLowerCase() === 'h') {
    document.getElementById('btnToolHighlighter').click();
  } else if (e.key.toLowerCase() === 'e') {
    document.getElementById('btnToolEraser').click();
  } else if (e.key.toLowerCase() === 'l') {
    document.getElementById('btnToolLine').click();
  } else if (e.key.toLowerCase() === 'r') {
    document.getElementById('btnToolRect').click();
  } else if (e.key.toLowerCase() === 'o') {
    document.getElementById('btnToolCircle').click();
  } else if (e.key.toLowerCase() === 'a') {
    document.getElementById('btnToolArrow').click();
  } else if (['1', '2', '3', '4'].includes(e.key)) {
    const sizeBtns = document.querySelectorAll('.size-btn');
    const idx = parseInt(e.key, 10) - 1;
    if (sizeBtns[idx]) sizeBtns[idx].click();
  }
});

// =========================================================
// Mouse & Touch Fallback Support
// =========================================================
let isMouseDown = false;
window.addEventListener('mousedown', (e) => {
  if (e.clientY < 95 || e.target.closest('.toolbar-wrapper, .status-hud, .pip-container, .guide-modal')) return;
  isMouseDown = true;
  initAudio();
  const pt = { x: e.clientX, y: e.clientY };
  STATE.mousePoint = pt;
  STATE.prevPoint = pt;

  if (STATE.tool === 'laser') {
    STATE.laserPoints.push({ x: pt.x, y: pt.y, time: performance.now() });
    return;
  }
  if (STATE.tool === 'spotlight') {
    return;
  }

  pushUndoState();
  STATE.currentStrokePoints = [pt];

  if (['line', 'rectangle', 'circle', 'arrow'].includes(STATE.tool)) {
    STATE.shapeStartPoint = pt;
    STATE.isDrawingShape = true;
  }
});

window.addEventListener('mousemove', (e) => {
  const curr = { x: e.clientX, y: e.clientY };
  STATE.mousePoint = curr;

  if (STATE.tool === 'spotlight' && !STATE.cameraActive) {
    STATE.smoothIndexTip = curr;
  }

  if (!isMouseDown) return;

  if (STATE.tool === 'laser') {
    STATE.laserPoints.push({ x: curr.x, y: curr.y, time: performance.now() });
    if (Math.random() < 0.4) spawnParticles(curr.x, curr.y, 1, '#FF1E56', 1.5);
    STATE.prevPoint = curr;
    return;
  }
  if (STATE.tool === 'spotlight') {
    STATE.prevPoint = curr;
    return;
  }

  if (STATE.tool === 'eraser') {
    eraseAt(curr, STATE.eraserRadius);
  } else if (['pen', 'neon', 'wand', 'highlighter'].includes(STATE.tool)) {
    STATE.currentStrokePoints.push(curr);
    if (STATE.tool === 'wand') {
      wandTrails.push({
        points: [STATE.prevPoint, curr],
        color: STATE.color,
        size: STATE.size * 1.5,
        bornAt: performance.now(),
      });
      spawnParticles(curr.x, curr.y, 1, STATE.color, 1.2);
    } else {
      drawSmoothStrokeSegment(
        STATE.currentStrokePoints,
        STATE.color,
        STATE.size,
        STATE.tool === 'highlighter',
        STATE.tool === 'neon'
      );
      if (STATE.tool === 'neon') spawnParticles(curr.x, curr.y, 1, STATE.color, 2);
    }
    STATE.prevPoint = curr;
  } else if (STATE.isDrawingShape) {
    STATE.prevPoint = curr;
  }
});

window.addEventListener('mouseup', (event) => {
  if (isMouseDown) {
    isMouseDown = false;
    finishStroke();
  }
});

// =========================================================
// Initialization & Camera Setup
// =========================================================
async function initCameraAndTracker() {
  showToast('Starting Camera & Gesture AI Engine...', '🚀', 3000);

  function cameraError(err) {
    STATE.cameraActive = false;
    hudFps.textContent = '— FPS';
    console.error('Camera access failed:', err);
    showToast('Webcam not active. Mouse/Trackpad drawing is fully active!', '🖱️', 5000);
  }
  try {
    await startHandInput(videoElement, onHandResults, cameraError);
    STATE.cameraActive = true;
    showToast('Ready! Lift 1 finger to Draw, 2 to Hover', '✨', 3500);
  } catch (err) {
    cameraError(err);
  }
}

// Start Application on Load
window.addEventListener('DOMContentLoaded', () => {
  initCameraAndTracker();
});

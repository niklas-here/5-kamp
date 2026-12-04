// Effekter: konfetti, ljud och vibration.

let audioCtx = null;
let soundOn = localStorage.getItem('fk_sound') !== 'off';

export function isSoundOn() {
  return soundOn;
}

export function setSound(on) {
  soundOn = on;
  localStorage.setItem('fk_sound', on ? 'on' : 'off');
}

// Måste anropas inne i ett klick för att ljud ska få spelas på mobil.
export function unlockAudio() {
  if (!soundOn) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { audioCtx = null; }
}

function tone(freq, start, dur, { type = 'square', vol = 0.06, slide = 0 } = {}) {
  if (!soundOn || !audioCtx) return;
  const t0 = audioCtx.currentTime + start;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(freq * slide, t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export const sound = {
  tick() { tone(900 + Math.random() * 500, 0, 0.04, { vol: 0.03 }); },
  pop() { tone(500, 0, 0.12, { type: 'triangle', vol: 0.08, slide: 1.8 }); },
  success() {
    [523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.18, { type: 'triangle', vol: 0.09 }));
  },
  fanfare() {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i * 0.11, i === 5 ? 0.5 : 0.16, { type: 'square', vol: 0.05 }));
  },
  sad() {
    [392, 370, 349, 330].forEach((f, i) => tone(f, i * 0.2, 0.22, { type: 'triangle', vol: 0.07 }));
  },
  error() { tone(200, 0, 0.3, { type: 'sawtooth', vol: 0.05, slide: 0.6 }); },
};

export function buzz(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* inte alla stöder vibration */ }
}

const COLORS = ['#ff4fa3', '#ffd84d', '#3be8ff', '#b6ff3b', '#ff8a3d', '#a78bff', '#ffffff'];
let particles = [];
let raf = null;

export function confetti({ count = 140, origin = null } = {}) {
  const canvas = document.getElementById('confetti');
  if (!canvas) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ox = origin ? origin.x : w / 2;
  const oy = origin ? origin.y : h * 0.35;
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
    const speed = 7 + Math.random() * 10;
    particles.push({
      x: ox, y: oy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 5 + Math.random() * 7,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      color: COLORS[(Math.random() * COLORS.length) | 0],
      shape: Math.random() < 0.3 ? 'circle' : 'rect',
      life: 0,
      max: 110 + Math.random() * 70,
    });
  }
  if (!raf) {
    const step = () => {
      ctx.clearRect(0, 0, w, h);
      particles = particles.filter((p) => p.life < p.max && p.y < h + 40);
      for (const p of particles) {
        p.life++;
        p.vy += 0.32;
        p.vx *= 0.985;
        p.vy *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        const fade = Math.min(1, (p.max - p.life) / 30);
        ctx.globalAlpha = fade;
        ctx.fillStyle = p.color;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (particles.length) raf = requestAnimationFrame(step);
      else { raf = null; ctx.clearRect(0, 0, w, h); }
    };
    raf = requestAnimationFrame(step);
  }
}

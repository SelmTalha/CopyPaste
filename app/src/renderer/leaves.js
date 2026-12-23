'use strict';
// Sonbahar temasının arka planı: rastgele aralıklarla doğan, savrularak düşen silik yapraklar.
// Kartların arkasında kalır; pencere gizliyken ya da Windows'ta animasyonlar kapalıyken çalışmaz.
(() => {
  const MAX = 12;
  const FPS = 24;
  const SHAPES = ['leaf-oval', 'leaf-maple', 'leaf-oak'];
  const COLORS = ['#8a4a24', '#74381c', '#8f6630', '#5f2d1c', '#7a5428'];
  const SVG = 'http://www.w3.org/2000/svg';
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const rand = (min, max) => min + Math.random() * (max - min);
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  let on = false;
  let timer = null;
  let ticker = null;
  let last = 0;
  let leaves = [];

  function spawn(progress = 0) {
    const scene = document.getElementById('leaves');
    if (!scene || scene.childElementCount >= MAX) return;
    const width = scene.clientWidth;
    const height = scene.clientHeight;
    const size = rand(16, 34);
    const leaf = document.createElementNS(SVG, 'svg');
    const use = document.createElementNS(SVG, 'use');
    use.setAttribute('href', '#' + pick(SHAPES));
    leaf.append(use);
    leaf.setAttribute('viewBox', '0 0 32 32');
    leaf.style.width = leaf.style.height = size + 'px';
    leaf.style.color = pick(COLORS);
    leaf.style.opacity = rand(0.35, 0.65).toFixed(2);

    // Rüzgâr yönü, salınım ve dönüş her yaprakta farklıdır.
    const start = rand(-0.1, 1) * width;
    const wind = rand(-0.12, 0.3) * width;
    const sway = rand(18, 60) * pick([-1, 1]);
    const turn = rand(120, 420) * pick([-1, 1]);
    const angle = rand(0, 360);
    scene.append(leaf);
    leaves.push({
      node: leaf, age: progress, life: rand(14, 26), height, start, wind, sway, turn, angle,
      swings: rand(1.5, 3.5) * Math.PI, phase: rand(0, 2 * Math.PI)
    });
  }

  // Hareket bilerek 24 karede tutulur: hızlandırma kapalıyken her kareyi işlemci çizer.
  function step() {
    const now = performance.now();
    const seconds = Math.min(0.2, (now - last) / 1000);
    last = now;
    leaves = leaves.filter((l) => {
      l.age += seconds / l.life;
      if (l.age >= 1) { l.node.remove(); return false; }
      const x = l.start + l.wind * l.age + l.sway * Math.sin(l.phase + l.swings * l.age);
      const y = -40 + (l.height + 80) * l.age;
      l.node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(l.angle + l.turn * l.age).toFixed(1)}deg)`;
      return true;
    });
  }

  function next() {
    clearTimeout(timer);
    if (!on || calm.matches || document.hidden) { clearInterval(ticker); ticker = null; return; }
    if (!ticker) { last = performance.now(); ticker = setInterval(step, 1000 / FPS); }
    timer = setTimeout(() => { spawn(); next(); }, rand(900, 2600));
  }

  function set(active) {
    if (active === on) return;
    on = active;
    document.getElementById('leaves')?.replaceChildren();
    leaves = [];
    if (on && !calm.matches) for (let i = 0; i < 6; i++) spawn(rand(0.05, 0.85)); // sahne boş açılmasın
    next();
    step();
  }

  document.addEventListener('visibilitychange', next);
  calm.addEventListener('change', () => { const was = on; set(false); set(was); });
  window.leaves = { set };
})();
